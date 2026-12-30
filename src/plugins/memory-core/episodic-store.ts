/**
 * 追加只写脱敏情节库（EpisodicStore）。
 *
 * 职责：维护按 turnIndex 升序排列的原始交互情节，提供严格因果截断（beforeTurn）、
 * 角色可见性过滤（viewer）、按 ID 确定性反查（支撑 MindMem 溯源链路解析）及可选 JSONL 持久化。
 * 边界与依赖方向：仅依赖 Node 文件系统与 `memory-core/types`。
 */

import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { MEMORY_FORMAT_VERSION, type EpisodicTurn } from './types.js'

/** 情节库构造选项。 */
export interface EpisodicStoreOptions {
  /** 可选 JSONL 落盘文件路径；省略时仅保存在内存中。 */
  readonly filePath?: string
  /** 可选脱敏函数；所有落盘内容写入前均须经过脱敏。 */
  readonly redactText?: (text: string) => string
}

/** 因果与可见性过滤边界。 */
export interface EpisodicAccessScope {
  /** 仅允许访问 turnIndex < beforeTurn 的记录。 */
  readonly beforeTurn?: number
  /** 仅允许访问对 viewer 可见的记录。 */
  readonly viewer?: string
}

interface PersistedEpisodeLine {
  readonly formatVersion: typeof MEMORY_FORMAT_VERSION
  readonly episode: EpisodicTurn
}

/** 判断单条情节是否满足因果与可见性约束。 */
export function isEpisodeAccessible(episode: EpisodicTurn, scope: EpisodicAccessScope = {}): boolean {
  if (scope.beforeTurn !== undefined && episode.turnIndex >= scope.beforeTurn) {
    return false
  }
  if (scope.viewer !== undefined && episode.visibleTo && episode.visibleTo.length > 0) {
    return episode.visibleTo.includes(scope.viewer)
  }
  return true
}

/**
 * 原始情节存储：确保所有记忆策略共享同一份可溯源的客观对话事实。
 */
export class EpisodicStore {
  private readonly episodesById = new Map<string, EpisodicTurn>()
  private orderedEpisodes: EpisodicTurn[] = []
  private readonly filePath?: string
  private readonly redactText: (text: string) => string

  constructor(options: EpisodicStoreOptions = {}) {
    this.filePath = options.filePath
    this.redactText = options.redactText ?? ((text: string) => text)
  }

  /** 从 JSONL 文件恢复历史情节（跳过损坏行而不阻断启动）。 */
  async loadFromDisk(): Promise<{ loaded: number; malformedLines: number }> {
    if (!this.filePath) return { loaded: 0, malformedLines: 0 }
    let raw: string
    try {
      raw = await readFile(this.filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { loaded: 0, malformedLines: 0 }
      }
      throw error
    }

    let loaded = 0
    let malformedLines = 0
    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const parsed = JSON.parse(trimmed) as Partial<PersistedEpisodeLine>
        if (
          parsed.formatVersion !== MEMORY_FORMAT_VERSION ||
          !parsed.episode ||
          typeof parsed.episode.id !== 'string' ||
          typeof parsed.episode.turnIndex !== 'number' ||
          typeof parsed.episode.content !== 'string'
        ) {
          malformedLines += 1
          continue
        }
        if (!this.episodesById.has(parsed.episode.id)) {
          this.episodesById.set(parsed.episode.id, parsed.episode)
          loaded += 1
        }
      } catch {
        malformedLines += 1
      }
    }
    this.rebuildOrder()
    return { loaded, malformedLines }
  }

  /** 追加一批情节记录（自动按 ID 去重、脱敏并维持 turnIndex 升序）。 */
  async append(turns: readonly EpisodicTurn[]): Promise<readonly EpisodicTurn[]> {
    const added: EpisodicTurn[] = []
    for (const rawTurn of turns) {
      if (this.episodesById.has(rawTurn.id)) continue
      const sanitized: EpisodicTurn = {
        ...rawTurn,
        content: this.redactText(rawTurn.content),
        ...(rawTurn.scene !== undefined ? { scene: this.redactText(rawTurn.scene) } : {}),
      }
      this.episodesById.set(sanitized.id, sanitized)
      added.push(sanitized)
    }

    if (added.length > 0) {
      this.rebuildOrder()
      if (this.filePath) {
        await mkdir(dirname(this.filePath), { recursive: true })
        const lines = added
          .map((episode) =>
            JSON.stringify({
              formatVersion: MEMORY_FORMAT_VERSION,
              episode,
            } satisfies PersistedEpisodeLine),
          )
          .join('\n')
        await appendFile(this.filePath, `${lines}\n`, 'utf8')
      }
    }
    return added
  }

  /** 按因果与可见性边界读取所有可访问情节（按 turnIndex 升序）。 */
  list(scope: EpisodicAccessScope = {}): readonly EpisodicTurn[] {
    if (scope.beforeTurn === undefined && scope.viewer === undefined) {
      return this.orderedEpisodes
    }
    return this.orderedEpisodes.filter((ep) => isEpisodeAccessible(ep, scope))
  }

  /** 按稳定 ID 列表反查情节，同时严格施加因果与可见性边界（供溯源链路解析使用）。 */
  getByIds(ids: readonly string[], scope: EpisodicAccessScope = {}): readonly EpisodicTurn[] {
    const seen = new Set<string>()
    const resolved: EpisodicTurn[] = []
    for (const id of ids) {
      if (seen.has(id)) continue
      seen.add(id)
      const ep = this.episodesById.get(id)
      if (!ep) continue
      if (!isEpisodeAccessible(ep, scope)) continue
      resolved.push(ep)
    }
    return resolved.sort((a, b) => a.turnIndex - b.turnIndex)
  }

  /** 读取单条情节（不绕过可选访问边界）。 */
  get(id: string, scope: EpisodicAccessScope = {}): EpisodicTurn | undefined {
    const ep = this.episodesById.get(id)
    if (!ep) return undefined
    return isEpisodeAccessible(ep, scope) ? ep : undefined
  }

  /** 当前已存储情节总数。 */
  size(): number {
    return this.episodesById.size
  }

  /** 清空内存与可选落盘文件。 */
  async clear(): Promise<void> {
    this.episodesById.clear()
    this.orderedEpisodes = []
    if (this.filePath) {
      await mkdir(dirname(this.filePath), { recursive: true })
      await writeFile(this.filePath, '', 'utf8')
    }
  }

  private rebuildOrder(): void {
    this.orderedEpisodes = [...this.episodesById.values()].sort(
      (a, b) => a.turnIndex - b.turnIndex || a.id.localeCompare(b.id),
    )
  }
}
