/**
 * Skills 发现与轻量 YAML Frontmatter 解析器。
 *
 * 职责：
 * 1. 按 project > env > user 优先级扫描标准 Agent Skills 目录（`<dir>/<skill>/SKILL.md`），
 *    自动忽略 `.` 开头的隐藏备份子目录（如 `.loctek-*-backup-*`）并按同名去重；
 * 2. 零第三方依赖解析 `SKILL.md` 的 YAML frontmatter（`name` / `description`）；
 * 3. 生成字典序稳定、字节级不变的 L1 `<available_skills>` 提示段，保护 KV Prompt Cache。
 */

import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import type { ResolvedSkill, SkillSource, SkillSummary, SkillsDiscoveryOptions } from './types.js'

const SKILL_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const MAX_FRONTMATTER_READ_BYTES = 16 * 1024
const DEFAULT_MAX_DESCRIPTION_CHARS = 70

/** 去掉 YAML 标量值外层的单引号或双引号，并还原常见转义。 */
function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\n/g, ' ')
      .replace(/\\\\/g, '\\')
      .trim()
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'").trim()
  }
  return trimmed
}

/**
 * 轻量解析 `SKILL.md` 顶部 YAML frontmatter 中的 `name` 与 `description`。
 * 支持单行引号/无引号标量以及 `|` / `>` 多行块标量，不引入重量级 YAML 依赖。
 */
export function parseSkillFrontmatter(markdown: string): { readonly name?: string; readonly description?: string } {
  const normalized = markdown.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) return {}
  const endIdx = normalized.indexOf('\n---', 4)
  if (endIdx < 0) return {}

  const block = normalized.slice(4, endIdx)
  const lines = block.split('\n')
  const fields = new Map<string, string>()

  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const match = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/)
    if (!match) {
      i += 1
      continue
    }
    const key = match[1]!.toLowerCase()
    const rawVal = match[2]!.trim()

    if (rawVal === '|' || rawVal === '>' || rawVal === '|-' || rawVal === '>-') {
      const collected: string[] = []
      i += 1
      while (i < lines.length) {
        const nextLine = lines[i]!
        if (nextLine.length > 0 && !/^[ \t]/.test(nextLine)) break
        collected.push(nextLine.trim())
        i += 1
      }
      fields.set(key, collected.filter(Boolean).join(' ').trim())
      continue
    }

    fields.set(key, unquoteYamlScalar(rawVal))
    i += 1
  }

  return {
    ...(fields.get('name') ? { name: fields.get('name') } : {}),
    ...(fields.get('description') ? { description: fields.get('description') } : {}),
  }
}

/** 将描述规整为单行并截断至预算长度，控制 L1 索引 Token 占用。 */
function compactDescription(raw: string, maxChars: number): string {
  const single = raw.replace(/\s+/g, ' ').trim()
  if (single.length <= maxChars) return single
  return `${single.slice(0, Math.max(16, maxChars - 1))}…`
}

/** 从指定根目录扫描一层非隐藏子目录中的 `SKILL.md`。 */
async function scanSkillsRoot(
  rootDir: string,
  source: SkillSource,
  maxDescriptionChars: number,
  seenByName: Map<string, ResolvedSkill>,
): Promise<void> {
  let entries
  try {
    entries = await readdir(rootDir, { withFileTypes: true })
  } catch {
    return
  }

  // 按目录名排序保证同一层级下发现顺序确定
  entries.sort((a, b) => a.name.localeCompare(b.name))

  for (const entry of entries) {
    // Why: 自动跳过 `.loctek-*-backup-*` 等隐藏备份目录与 `.DS_Store`，防止旧备份与正式技能冲突
    if (entry.name.startsWith('.')) continue
    const candidateDir = join(rootDir, entry.name)
    let realSkillDir: string
    try {
      const st = await stat(candidateDir)
      if (!st.isDirectory()) continue
      realSkillDir = await realpath(candidateDir)
    } catch {
      continue
    }

    const skillFileCandidate = join(realSkillDir, 'SKILL.md')
    let realSkillFile: string
    let headText: string
    try {
      realSkillFile = await realpath(skillFileCandidate)
      const rawBuf = await readFile(realSkillFile)
      headText = rawBuf.subarray(0, MAX_FRONTMATTER_READ_BYTES).toString('utf8')
    } catch {
      continue
    }

    const parsed = parseSkillFrontmatter(headText)
    const name = parsed.name?.trim()
    const desc = parsed.description?.trim()
    if (!name || !desc || !SKILL_NAME_PATTERN.test(name)) continue
    if (seenByName.has(name)) continue

    seenByName.set(name, {
      name,
      description: compactDescription(desc, maxDescriptionChars),
      source,
      skillDir: realSkillDir,
      skillFilePath: realSkillFile,
    })
  }
}

/** 解析环境变量 `HARNEVO_SKILLS_DIRS`（支持当前平台路径分隔符）。 */
export function parseEnvSkillsDirs(envValue = process.env.HARNEVO_SKILLS_DIRS): string[] {
  if (!envValue) return []
  return envValue
    .split(delimiter)
    .map(item => item.trim())
    .filter(Boolean)
}

/**
 * 按 project > env > user 优先级发现所有可用 Skills，返回按名称字典序稳定排序的解析列表。
 */
export async function discoverSkills(options: SkillsDiscoveryOptions): Promise<readonly ResolvedSkill[]> {
  const workspaceRoot = resolve(options.workspaceRoot)
  const home = resolve(options.homeDir ?? homedir())
  const includeUserDirs = options.includeUserDirs ?? true
  const maxDescriptionChars = options.maxDescriptionChars ?? DEFAULT_MAX_DESCRIPTION_CHARS

  const roots: Array<{ readonly dir: string; readonly source: SkillSource }> = [
    { dir: join(workspaceRoot, '.harnevo', 'skills'), source: 'project' },
    { dir: join(workspaceRoot, '.agents', 'skills'), source: 'project' },
    { dir: join(workspaceRoot, '.claude', 'skills'), source: 'project' },
  ]

  const extraList = [...(options.extraDirs ?? []), ...(includeUserDirs ? parseEnvSkillsDirs() : [])]
  for (const dir of extraList) {
    roots.push({ dir: resolve(dir), source: 'env' })
  }

  if (includeUserDirs) {
    roots.push(
      { dir: join(home, '.harnevo', 'skills'), source: 'user' },
      { dir: join(home, '.agents', 'skills'), source: 'user' },
      { dir: join(home, '.claude', 'skills'), source: 'user' },
    )
  }

  const seenDirs = new Set<string>()
  const byName = new Map<string, ResolvedSkill>()

  for (const item of roots) {
    if (seenDirs.has(item.dir)) continue
    seenDirs.add(item.dir)
    await scanSkillsRoot(item.dir, item.source, maxDescriptionChars, byName)
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** 将内部解析记录转为可安全暴露给外层的脱敏摘要（剥离宿主机绝对路径）。 */
export function toSkillSummaries(skills: readonly ResolvedSkill[]): readonly SkillSummary[] {
  return skills.map(({ name, description, source }) => ({ name, description, source }))
}

/**
 * 生成可稳定注入 System Prompt 的 L1 `<available_skills>` 目录段。
 * 保持按名称排序且字节稳定，避免破坏供应商 KV Prompt Cache。
 */
export function formatSkillsPromptSection(skills: readonly SkillSummary[]): string {
  if (skills.length === 0) return ''
  const lines = [
    '<available_skills>',
    '以下技能已安装在本环境（仅列出轻量目录）。当用户明确点名某个技能或当前任务明显适用某技能时，请优先调用 `read_skill(name="...")` 加载完整 `SKILL.md` 工作流后再执行，不要凭空猜测技能步骤：',
    ...skills.map(s => `- ${s.name}: ${s.description}`),
    '</available_skills>',
  ]
  return lines.join('\n')
}
