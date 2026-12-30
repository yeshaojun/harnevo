/**
 * 零外部依赖的中英文混合 BM25 + 时间衰减初筛检索器。
 *
 * 职责：在无需 Embedding API 与向量数据库的前提下，为传统画像与 MindMem 提供完全公平、
 * 可复现的候选情节初筛能力（遵循严格因果截断与可见性边界）。
 * 边界与依赖方向：纯计算模块，仅依赖 `memory-core/types` 与 `episodic-store`。
 */

import { isEpisodeAccessible } from './episodic-store.js'
import type { EpisodicRetriever, EpisodicSearchHit, EpisodicSearchQuery, EpisodicTurn } from './types.js'

const ENGLISH_STOPWORDS = new Set([
  'the', 'is', 'are', 'was', 'were', 'am', 'be', 'been', 'to', 'of', 'in', 'on', 'at', 'for', 'with',
  'and', 'or', 'but', 'not', 'this', 'that', 'it', 'as', 'by', 'from', 'an', 'we', 'you', 'they', 'he', 'she',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'can', 'could', 'should', 'my', 'your', 'our',
])

const CJK_STOP_CHARS = new Set([
  '的', '了', '是', '在', '我', '你', '他', '她', '它', '们', '这', '那', '就', '都', '也', '和',
  '与', '或', '吗', '呢', '吧', '啊', '哦', '嗯', '呀', '着', '过', '把', '被', '让', '给', '对',
  '于', '很', '挺', '真', '太', '最', '更', '一', '个', '下', '上', '里', '中', '有', '没', '不',
])

/**
 * 面向中英文混合对话的轻量确定性分词器。
 * Why: 英文按标识符/单词切分，中文同时生成双字 bigram 与有效单字，兼顾精确短语匹配与单字泛化，
 * 且零第三方分词依赖、跨平台结果完全确定。
 */
export function tokenizeForMemory(text: string): string[] {
  const tokens: string[] = []
  const normalized = text.toLowerCase()

  // 1. 提取英文、数字与代码标识符（保留连字符/下划线内的片段与整体）
  const asciiMatches = normalized.match(/[a-z0-9][a-z0-9_-]*/g) ?? []
  for (const raw of asciiMatches) {
    if (raw.length >= 2 && !ENGLISH_STOPWORDS.has(raw)) {
      tokens.push(raw)
    }
    if (raw.includes('-') || raw.includes('_')) {
      for (const part of raw.split(/[-_]+/)) {
        if (part.length >= 2 && !ENGLISH_STOPWORDS.has(part)) {
          tokens.push(part)
        }
      }
    }
  }

  // 2. 提取连续中文片段：长度>=2时仅生成双字 bigram（避免“今天/这几天”因单字“天”误命中），单字片段仅保留非停用字
  const cjkSegments = normalized.match(/[\u4e00-\u9fff]+/g) ?? []
  for (const seg of cjkSegments) {
    const chars = [...seg]
    if (chars.length === 1) {
      const ch = chars[0]!
      if (!CJK_STOP_CHARS.has(ch)) {
        tokens.push(ch)
      }
      continue
    }
    for (let i = 0; i + 1 < chars.length; i += 1) {
      const ch = chars[i]!
      const next = chars[i + 1]!
      if (!CJK_STOP_CHARS.has(ch) || !CJK_STOP_CHARS.has(next)) {
        tokens.push(`${ch}${next}`)
      }
    }
  }

  return tokens
}

/** HybridBm25Retriever 配置选项。 */
export interface HybridBm25RetrieverOptions {
  /** BM25 词频饱和参数 k1，默认 1.5。 */
  readonly k1?: number
  /** BM25 文档长度归一化参数 b，默认 0.75。 */
  readonly b?: number
  /** 默认时间新鲜度权重，默认 0.12。 */
  readonly defaultRecencyWeight?: number
}

/**
 * Okapi BM25 + 时间新鲜度混合检索器。
 * 只有词法得分 > 0 的文档才会进入命中结果，避免在零相关查询上用无关旧对话污染上下文。
 */
export class HybridBm25Retriever implements EpisodicRetriever {
  private readonly k1: number
  private readonly b: number
  private readonly defaultRecencyWeight: number

  constructor(options: HybridBm25RetrieverOptions = {}) {
    this.k1 = options.k1 ?? 1.5
    this.b = options.b ?? 0.75
    this.defaultRecencyWeight = options.defaultRecencyWeight ?? 0.12
  }

  search(episodes: readonly EpisodicTurn[], query: EpisodicSearchQuery): readonly EpisodicSearchHit[] {
    if (query.topK <= 0) return []
    const accessible = episodes.filter((ep) =>
      isEpisodeAccessible(ep, { beforeTurn: query.beforeTurn, viewer: query.viewer }),
    )
    if (accessible.length === 0) return []

    const queryTokens = [...new Set(tokenizeForMemory(query.query))]
    if (queryTokens.length === 0) return []

    // 预计算文档词频与文档频率
    const docs = accessible.map((episode) => {
      const text = [episode.scene ?? '', episode.content].filter(Boolean).join(' ')
      const tokens = tokenizeForMemory(text)
      const tf = new Map<string, number>()
      for (const tok of tokens) {
        tf.set(tok, (tf.get(tok) ?? 0) + 1)
      }
      return { episode, length: tokens.length, tf }
    })

    const docCount = docs.length
    const avgDocLen =
      docs.reduce((sum, d) => sum + d.length, 0) / Math.max(1, docCount)

    const df = new Map<string, number>()
    for (const qTok of queryTokens) {
      let count = 0
      for (const d of docs) {
        if (d.tf.has(qTok)) count += 1
      }
      df.set(qTok, count)
    }

    const minTurn = accessible[0]!.turnIndex
    const maxTurn = accessible[accessible.length - 1]!.turnIndex
    const turnSpan = Math.max(1, maxTurn - minTurn)
    const recencyWeight = Math.min(1, Math.max(0, query.recencyWeight ?? this.defaultRecencyWeight))

    const rawHits: Array<{ episode: EpisodicTurn; lexicalScore: number; recencyScore: number }> = []
    let maxLexical = 0

    for (const d of docs) {
      let bm25 = 0
      for (const qTok of queryTokens) {
        const freq = d.tf.get(qTok) ?? 0
        if (freq === 0) continue
        const docFreq = df.get(qTok) ?? 0
        // 标准 BM25+ 平滑 IDF，确保小语料库下全文档出现词仍保留微弱正权重
        const idf = Math.log(1 + (docCount - docFreq + 0.5) / (docFreq + 0.5))
        // 双字中文词与长英文词给予轻微权重倾斜，抑制单字噪声
        const termBoost = qTok.length >= 2 ? 1.35 : 0.7
        const denom = freq + this.k1 * (1 - this.b + this.b * (d.length / Math.max(1, avgDocLen)))
        bm25 += termBoost * idf * ((freq * (this.k1 + 1)) / denom)
      }

      if (bm25 <= 0) continue
      if (bm25 > maxLexical) maxLexical = bm25
      const recencyScore = turnSpan === 0 ? 1 : (d.episode.turnIndex - minTurn) / turnSpan
      rawHits.push({ episode: d.episode, lexicalScore: bm25, recencyScore })
    }

    if (rawHits.length === 0) return []

    const hits: EpisodicSearchHit[] = rawHits.map((item) => {
      const normalizedLexical = maxLexical > 0 ? item.lexicalScore / maxLexical : 0
      const score = (1 - recencyWeight) * normalizedLexical + recencyWeight * item.recencyScore
      return {
        episode: item.episode,
        score,
        lexicalScore: item.lexicalScore,
        recencyScore: item.recencyScore,
      }
    })

    hits.sort((a, b) => b.score - a.score || b.episode.turnIndex - a.episode.turnIndex)
    return hits.slice(0, query.topK)
  }
}
