/**
 * 按需加载技能完整说明与附属资料的只读工具（`read_skill`）。
 *
 * 职责：实现 Skills 渐进式披露的 L2（读取完整 SKILL.md）与 L3（读取 Skill 目录内附属参考文件），
 * 严格校验 `realpath` 边界、拒绝隐藏/敏感/二进制文件，并统一执行行号分页与脱敏。
 */

import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ToolSpec, ToolValidationResult } from '../tool-registry/index.js'
import type { ResolvedSkill } from './types.js'

const DEFAULT_LIMIT = 400
const MAX_LIMIT = 600
const MAX_LINE_CHARS = 1_000
const MAX_AUX_FILES_LIST = 20
const ALLOWED_KEYS = new Set(['name', 'file', 'offset', 'limit'])
const SENSITIVE_AUX_PATTERN =
  /(?:^|[\\/])(?:credentials?|secrets?|id_rsa|id_ed25519)(?:[./\\]|$)|\.(?:pem|key|p12|pfx|env|log)$/i

export interface ReadSkillArgs {
  readonly name: string
  readonly file?: string
  readonly offset: number
  readonly limit: number
}

function validateReadSkillArgs(rawArgs: unknown): ToolValidationResult<ReadSkillArgs> {
  const args = rawArgs as Record<string, unknown> | null
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, code: 'invalid_arguments' }
  }
  const keys = Object.keys(args)
  if (keys.length === 0 || keys.some(k => !ALLOWED_KEYS.has(k))) {
    return { ok: false, code: 'invalid_arguments' }
  }
  if (typeof args.name !== 'string' || !args.name.trim() || args.name.length > 80 || args.name.includes('\0')) {
    return { ok: false, code: 'invalid_arguments', message: 'name 必须为非空技能名' }
  }

  let file: string | undefined
  if (args.file !== undefined) {
    if (
      typeof args.file !== 'string' ||
      !args.file.trim() ||
      args.file.length > 256 ||
      args.file.includes('\0') ||
      isAbsolute(args.file.trim())
    ) {
      return { ok: false, code: 'invalid_arguments', message: 'file 必须为 Skill 目录内合法相对路径' }
    }
    file = args.file.trim()
  }

  let offset = 1
  if (args.offset !== undefined) {
    if (typeof args.offset !== 'number' || !Number.isSafeInteger(args.offset) || args.offset < 1) {
      return { ok: false, code: 'invalid_arguments', message: 'offset 必须为正整数' }
    }
    offset = args.offset
  }

  let limit = DEFAULT_LIMIT
  if (args.limit !== undefined) {
    if (typeof args.limit !== 'number' || !Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > MAX_LIMIT) {
      return { ok: false, code: 'invalid_arguments', message: `limit 必须为 1–${MAX_LIMIT} 的整数` }
    }
    limit = args.limit
  }

  return {
    ok: true,
    data: {
      name: args.name.trim(),
      ...(file ? { file } : {}),
      offset,
      limit,
    },
  }
}

/** 校验附属文件路径必须严格落在 `skillDir` 物理边界内且不含隐藏/敏感路径段。 */
async function resolveSkillAuxFile(
  skillDir: string,
  relInput: string,
): Promise<{ readonly ok: true; readonly absolutePath: string; readonly relativePath: string } | { readonly ok: false; readonly code: 'path_denied' | 'file_not_found' }> {
  const lexical = resolve(skillDir, relInput)
  const relLex = relative(skillDir, lexical)
  if (!relLex || isAbsolute(relLex) || relLex === '..' || relLex.startsWith('..' + sep)) {
    return { ok: false, code: 'path_denied' }
  }
  const parts = relLex.split(/[\\/]/).filter(Boolean)
  if (parts.some(p => p.startsWith('.') || p === 'node_modules') || SENSITIVE_AUX_PATTERN.test(relLex)) {
    return { ok: false, code: 'path_denied' }
  }

  let physical: string
  try {
    physical = await realpath(lexical)
  } catch {
    return { ok: false, code: 'file_not_found' }
  }
  const relPhys = relative(skillDir, physical)
  if (!relPhys || isAbsolute(relPhys) || relPhys === '..' || relPhys.startsWith('..' + sep)) {
    return { ok: false, code: 'path_denied' }
  }
  const physParts = relPhys.split(/[\\/]/).filter(Boolean)
  if (physParts.some(p => p.startsWith('.') || p === 'node_modules') || SENSITIVE_AUX_PATTERN.test(relPhys)) {
    return { ok: false, code: 'path_denied' }
  }
  return {
    ok: true,
    absolutePath: physical,
    relativePath: relPhys.split(sep).join('/'),
  }
}

/** 浅层列举 Skill 目录内的非隐藏附属文件（最多 2 层、最多 20 项），方便模型按需查阅。 */
async function listAuxFiles(skillDir: string): Promise<string[]> {
  const results: string[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 2 || results.length >= MAX_AUX_FILES_LIST) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (results.length >= MAX_AUX_FILES_LIST) break
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.isSymbolicLink()) continue
      const full = join(dir, entry.name)
      const rel = relative(skillDir, full).split(sep).join('/')
      if (entry.isDirectory()) {
        await walk(full, depth + 1)
      } else if (entry.isFile() && rel !== 'SKILL.md' && !SENSITIVE_AUX_PATTERN.test(rel)) {
        results.push(rel)
      }
    }
  }
  await walk(skillDir, 0)
  return results
}

function clipLine(line: string): string {
  if (line.length <= MAX_LINE_CHARS) return line
  return `${line.slice(0, MAX_LINE_CHARS)}…[line truncated]`
}

/** 构造 `read_skill` 只读并发安全工具规格。 */
export function createReadSkillTool(skills: readonly ResolvedSkill[]): ToolSpec<ReadSkillArgs> {
  const byName = new Map<string, ResolvedSkill>(skills.map(s => [s.name, s]))

  return {
    definition: {
      name: 'read_skill',
      description:
        '按技能名读取已安装 Skill 的完整 SKILL.md 说明，或通过 file 参数按需读取该技能目录内的附属文档（如 references/...）。',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '目标技能名称（须匹配 <available_skills> 中的 name）。' },
          file: { type: 'string', description: '可选，该技能目录内的相对文件路径；省略时读取 SKILL.md。' },
          offset: { type: 'integer', minimum: 1, description: '可选，起始行号（1-based，默认 1）。' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `可选，最多返回行数（默认 ${DEFAULT_LIMIT}，最大 ${MAX_LIMIT}）。` },
        },
        required: ['name'],
        additionalProperties: false,
      },
    },
    source: 'builtin',
    sideEffect: 'read_only',
    idempotent: true,
    visibility: 'eager',
    validate: validateReadSkillArgs,
    isConcurrencySafe: () => true,
    async execute(args, context) {
      context.signal.throwIfAborted()
      const skill = byName.get(args.name)
      if (!skill) {
        const available = [...byName.keys()].slice(0, 30).join(', ')
        return {
          status: 'error',
          output: `skill_not_found: "${args.name}"${available ? ` (available: ${available})` : ''}`,
        }
      }

      let targetPath = skill.skillFilePath
      let targetLabel = 'SKILL.md'
      if (args.file) {
        const resolved = await resolveSkillAuxFile(skill.skillDir, args.file)
        if (!resolved.ok) {
          return { status: 'error', output: resolved.code }
        }
        targetPath = resolved.absolutePath
        targetLabel = resolved.relativePath
      }

      let rawBuf: Buffer
      try {
        const st = await stat(targetPath)
        if (!st.isFile()) return { status: 'error', output: 'not_a_file' }
        rawBuf = await readFile(targetPath)
      } catch {
        return { status: 'error', output: 'file_not_found' }
      }

      // 检测前 8 KiB 是否包含 NUL 字节，拒绝二进制文件
      const probe = rawBuf.subarray(0, Math.min(8192, rawBuf.length))
      if (probe.includes(0)) {
        return { status: 'error', output: 'binary_file_not_supported' }
      }

      const text = context.redactText(rawBuf.toString('utf8'))
      const lines = text.split(/\r?\n/)
      const startIdx = Math.max(0, args.offset - 1)
      const slice = lines.slice(startIdx, startIdx + args.limit)

      const headerLines: string[] = [
        `[skill=${skill.name} | source=${skill.source} | file=${targetLabel} | totalLines=${lines.length} | offset=${args.offset}]`,
        `[baseDir=${skill.skillDir}]`,
      ]
      if (!args.file && args.offset === 1) {
        const aux = await listAuxFiles(skill.skillDir)
        if (aux.length > 0) {
          headerLines.push(`[auxiliary_files: ${aux.join(', ')} (如需运行技能脚本请直接使用 baseDir 拼接相对路径，切勿全盘 find /)]`)
        }
      }

      const headerText = headerLines.join('\n')
      const budget = Math.max(512, context.maxOutputBytes - Buffer.byteLength(headerText, 'utf8') - 256)
      const bodyLines: string[] = []
      let accBytes = 0
      let byteCapped = false
      for (let i = 0; i < slice.length; i += 1) {
        const lineNo = startIdx + i + 1
        const formatted = `${lineNo} | ${clipLine(slice[i]!)}`
        const lineBytes = Buffer.byteLength(formatted, 'utf8') + 1
        if (accBytes + lineBytes > budget && bodyLines.length > 0) {
          byteCapped = true
          break
        }
        bodyLines.push(formatted)
        accBytes += lineBytes
      }

      const lastShown = startIdx + bodyLines.length
      const footer =
        byteCapped || lastShown < lines.length
          ? `\n[showing lines ${args.offset}..${lastShown} of ${lines.length}; call read_skill(name="${skill.name}"${args.file ? `, file="${args.file}"` : ''}, offset=${lastShown + 1}) for more]`
          : ''

      return {
        status: 'success',
        output: `${headerText}\n${bodyLines.join('\n')}${footer}`,
      }
    },
  }
}
