/**
 * Trial 隔离沙盒模块：为每次尝试创建干净的临时工作区副本并剔除版本历史。
 *
 * 职责：保证每次 Trial 彼此独立、不污染源 Fixture、且无法通过 `.git` 历史窥探历史解答。
 * 边界与依赖方向：仅依赖 Node 文件 API 与 `./types.js`。
 */

import { cp, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import type { TrialSandbox } from './types.js'

/**
 * 深拷贝 fixtureDir 至独立临时目录，递归过滤任意层级的 `.git` 目录或文件。
 * Why: Anthropic Step 4 指出模型在评测中可能翻看 `.git` 历史获取不公平线索；
 * 强制剥离 `.git` 并隔离临时目录，同时确保失败时支持按需保留现场。
 */
export async function prepareTrialSandbox(
  fixtureDir: string,
  options: { readonly prefix?: string } = {},
): Promise<TrialSandbox> {
  const resolvedSource = resolve(fixtureDir)
  const sourceStat = await stat(resolvedSource)
  if (!sourceStat.isDirectory()) {
    throw new Error(`fixture_not_directory: ${resolvedSource}`)
  }

  const prefix = options.prefix ?? 'harnevo-eval-trial-'
  const workspaceRoot = await mkdtemp(join(tmpdir(), prefix))
  try {
    await cp(resolvedSource, workspaceRoot, {
      recursive: true,
      force: true,
      errorOnExist: false,
      filter: (src) => basename(src) !== '.git',
    })
  } catch (error) {
    await rm(workspaceRoot, { recursive: true, force: true }).catch(() => {})
    throw error
  }

  let cleaned = false
  return {
    workspaceRoot,
    async cleanup() {
      if (cleaned) return
      cleaned = true
      await rm(workspaceRoot, { recursive: true, force: true })
    },
  }
}
