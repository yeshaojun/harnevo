/**
 * 本地目录浏览器与 macOS 原生文件夹选择弹窗封装（零外部依赖）。
 *
 * 职责：
 * 1. `browseLocalDirectory`：在本地工作台提供只读、受控的目录树浏览能力（仅列目录、不读文件内容）；
 * 2. `pickNativeDirectory`：在 macOS 上通过 `osascript` 拉起原生 Finder 文件夹选择弹窗，
 *    准确区分选中、用户取消与非 macOS 平台降级。
 */

import { execFile } from 'node:child_process'
import { readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { DirectoryBrowseEntry, DirectoryBrowseResult, NativeDirectoryPickResult } from './types.js'
import { detectGitInfo, expandHomePath, isForbiddenSystemDirectory } from './validator.js'

const MAX_BROWSE_ENTRIES = 200
const PICKER_TIMEOUT_MS = 120_000

/** 受控浏览本地子目录列表（仅列非隐藏常规目录，绝不读取任何文件内容）。 */
export async function browseLocalDirectory(
  rawPath?: string,
  homeDir = homedir(),
): Promise<{ readonly ok: true; readonly data: DirectoryBrowseResult } | { readonly ok: false; readonly message: string }> {
  const targetInput = rawPath && rawPath.trim() ? expandHomePath(rawPath, homeDir) : resolve(homeDir)
  let currentPath: string
  try {
    currentPath = await realpath(resolve(targetInput))
    const st = await stat(currentPath)
    if (!st.isDirectory()) {
      return { ok: false, message: `不是有效目录：${currentPath}` }
    }
  } catch {
    return { ok: false, message: `无法访问目录：${targetInput}` }
  }

  let dirEntries
  try {
    dirEntries = await readdir(currentPath, { withFileTypes: true })
  } catch {
    return { ok: false, message: `无权限读取目录内容：${currentPath}` }
  }

  const subDirs = dirEntries
    .filter(e => !e.name.startsWith('.') && e.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_BROWSE_ENTRIES)

  const entries: DirectoryBrowseEntry[] = await Promise.all(
    subDirs.map(async (entry) => {
      const fullPath = join(currentPath, entry.name)
      const git = await detectGitInfo(fullPath)
      return {
        name: entry.name,
        path: fullPath,
        isGitRepo: git.isGitRepo,
      }
    }),
  )

  const parent = dirname(currentPath)
  const parentPath = parent === currentPath ? null : parent
  const git = await detectGitInfo(currentPath)

  return {
    ok: true,
    data: {
      currentPath,
      parentPath,
      isGitRepo: git.isGitRepo,
      canSelectCurrent: !isForbiddenSystemDirectory(currentPath),
      entries,
    },
  }
}

/**
 * 在 macOS 上调起原生系统文件夹选择弹窗（非 macOS 平台返回 unsupported 供前端降级至内置目录浏览器）。
 */
export function pickNativeDirectory(initialPath?: string): Promise<NativeDirectoryPickResult> {
  if (process.platform !== 'darwin') {
    return Promise.resolve({
      status: 'unsupported',
      message: '当前操作系统不支持原生文件夹弹窗，请直接输入路径或使用内置目录浏览器。',
    })
  }

  const safeInitial = initialPath && !initialPath.includes('\0') ? resolve(initialPath) : undefined
  const scriptLines = [
    'on run argv',
    '  try',
    '    if (count of argv) > 0 and (item 1 of argv) is not "" then',
    '      set defaultLoc to POSIX file (item 1 of argv)',
    '      set chosen to choose folder with prompt "选择 Harnevo 项目工作目录" default location defaultLoc',
    '    else',
    '      set chosen to choose folder with prompt "选择 Harnevo 项目工作目录"',
    '    end if',
    '    return POSIX path of chosen',
    '  on error errMsg number errNum',
    '    if errNum is -128 then',
    '      return "__HARNEVO_PICK_CANCELLED__"',
    '    end if',
    '    error errMsg number errNum',
    '  end try',
    'end run',
  ]

  const args = ['-e', scriptLines.join('\n'), ...(safeInitial ? [safeInitial] : [])]

  return new Promise<NativeDirectoryPickResult>((resolvePick) => {
    execFile('osascript', args, { timeout: PICKER_TIMEOUT_MS }, (error, stdout, stderr) => {
      if (error) {
        const msg = (stderr || error.message || '').trim()
        if (msg.includes('-128') || /user canceled/i.test(msg)) {
          resolvePick({ status: 'cancelled' })
          return
        }
        resolvePick({ status: 'error', message: `打开系统文件夹选择器失败：${msg || 'unknown_error'}` })
        return
      }
      const selected = stdout.trim()
      if (!selected || selected === '__HARNEVO_PICK_CANCELLED__') {
        resolvePick({ status: 'cancelled' })
        return
      }
      resolvePick({ status: 'selected', path: selected.replace(/\/+$/, '') || '/' })
    })
  })
}
