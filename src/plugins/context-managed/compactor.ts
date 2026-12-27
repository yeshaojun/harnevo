/**
 * 上下文阶梯压缩核心引擎（纯算法与语义单元切分模块）。
 *
 * 职责：
 * 1. 按不可拆分的原子语义单元切分历史消息，确保任何压缩都严格满足内核 `assertPairedHistory` 配对不变量；
 * 2. 执行工具感知的分窗口 L1 Micro-Compaction（噪声工具保留最近 2 步，read_file 保留最近 4 步，避免重复读文件）；
 * 3. 执行带粘性压缩边界（Sticky Boundary + 高低水位迟滞）的 L2 语义摘要 Compaction，
 *    避免后续每步重复调用摘要模型，同时始终保留当前轮原始 `user` 提问作为指令锚点；
 * 4. 守住最终 UTF-8 字节硬上限与全链路脱敏边界。
 */

import { createHash } from 'node:crypto'
import type { AssistantMessage, Message, ToolCall } from '../../kernel/index.js'
import type {
  CompactionStage,
  ContextSnapshotStats,
  ContextSummarizer,
  ManagedContextOptions,
} from './types.js'

// 面向现代百万（1M）上下文窗口的默认阶梯水位（平时不提前改写历史前缀，最大化吃满 90%+ KV Prompt Cache）：
// - L1：1 MiB（~250K–300K tokens）触发粘性批处理微压缩
// - L2：2 MiB（~550K–650K tokens）触发粘性语义摘要
// - Max：3.5 MiB（~900K–1M tokens，略低于适配器 4 MiB 请求体上限）
const DEFAULT_MAX_BYTES = 3_584 * 1024
const DEFAULT_L1_TRIGGER_BYTES = 1_024 * 1024
const DEFAULT_L1_KEEP_RECENT_NOISE_TURNS = 2
const DEFAULT_L1_KEEP_RECENT_TOOL_TURNS = 4
const DEFAULT_L1_MIN_FOLD_BYTES = 600
const DEFAULT_L2_TRIGGER_BYTES = 2_048 * 1024
const DEFAULT_L2_KEEP_RECENT_UNITS = 2
const DEFAULT_SUMMARY_TIMEOUT_MS = 15_000
const MAX_STUB_PREVIEW_CHARS = 120
const MAX_SUMMARY_CHARS = 4_000

/** 不可拆分的原子消息单元，保证任意边界裁剪绝不拆散 assistant.toolCalls 与对应 tool 结果。 */
export interface SemanticUnit {
  readonly kind: 'user' | 'assistant_text' | 'tool_turn'
  readonly messages: Message[]
}

/**
 * 粘性 L1 微压缩状态（实现高低水位批处理迟滞，避免每前进一步都改写历史前缀击穿 KV Prompt Cache）。
 */
export interface StickyL1State {
  /** 已冻结折叠的前缀原始单元数量（exclusive）。 */
  frozenUnitCount: number
  /** 对应前 frozenUnitCount 个原始单元的内容哈希，用于检测会话切换或前缀变更。 */
  prefixHash: string
  /** 已冻结的 callId -> 确定性折叠存根文本映射，确保每步回放前缀 100% 字节级一致。 */
  readonly stubsByCallId: Map<string, string>
}

/**
 * 粘性 L2 压缩状态（实现高低水位迟滞，避免触发 L2 后每前进一步都穿透缓存重复摘要）。
 */
export interface StickyCompactionState {
  /** 已归入 summaryText 的原始前缀单元数量。 */
  compactedUnitCount: number
  /** 对应前 compactedUnitCount 个原始单元的内容哈希，用于检测会话切换或前缀变更。 */
  prefixHash: string
  /** 已生成的脱敏结构化摘要正文。 */
  summaryText: string
  /** 该摘要是否来源于确定性兜底裁剪。 */
  isFallback: boolean
}

/** 将有序对话消息切分为原子语义单元（不含顶部 system 消息）。 */
export function partitionSemanticUnits(messages: readonly Message[]): SemanticUnit[] {
  const units: SemanticUnit[] = []
  let i = 0
  while (i < messages.length) {
    const msg = messages[i]!
    if (msg.role === 'user') {
      units.push({ kind: 'user', messages: [msg] })
      i += 1
      continue
    }
    if (msg.role === 'assistant' && msg.toolCalls.length > 0) {
      const group: Message[] = [msg]
      i += 1
      while (i < messages.length && messages[i]!.role === 'tool') {
        group.push(messages[i]!)
        i += 1
      }
      units.push({ kind: 'tool_turn', messages: group })
      continue
    }
    units.push({ kind: 'assistant_text', messages: [msg] })
    i += 1
  }
  return units
}

/** 估算完整入模消息 JSON 的 UTF-8 字节数。 */
export function measureMessagesBytes(messages: readonly Message[]): number {
  return Buffer.byteLength(JSON.stringify(messages), 'utf8')
}

/** 提取工具调用简短目标参数，便于 L1 折叠存根保留可追溯上下文。 */
function formatCallTarget(call: ToolCall | undefined): string {
  if (!call) return 'tool'
  const args = call.arguments && typeof call.arguments === 'object' ? (call.arguments as Record<string, unknown>) : null
  if (args) {
    const target =
      typeof args.path === 'string' && args.path
        ? args.path
        : typeof args.pattern === 'string' && args.pattern
          ? args.pattern
          : typeof args.command === 'string' && args.command
            ? args.command.slice(0, 48)
            : ''
    if (target) return `${call.name}(${target})`
  }
  return call.name
}

/** 生成单行脱敏预览片段。 */
function singleLinePreview(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > maxChars ? `${clean.slice(0, maxChars)}…` : clean
}

/**
 * L1 微压缩（分工具窗口）：
 * - Pass 1：对 `grep`/`bash`/`list_dir`/`glob` 等噪声输出，只保留最近 `keepRecentNoiseTurns`（默认 2）步原文，更早大输出立即折叠；
 * - Pass 2：仅当 Pass 1 后仍达到 `triggerBytes` 时，才对超过 `keepRecentToolTurns`（默认 4）步的 `read_file` 正文执行折叠。
 * Why: 既能快速压住 `bash`/`grep` 探索噪声（防止 66 KiB 尾部膨胀），又保护近期已读目标文件不被过早抹掉引发重读循环。
 */
export function applyL1MicroCompaction(
  units: readonly SemanticUnit[],
  options: {
    readonly keepRecentNoiseTurns?: number
    readonly keepRecentToolTurns: number
    readonly minFoldBytes: number
    readonly triggerBytes?: number
    readonly redactText: (text: string) => string
  },
): {
  readonly compactedCount: number
  readonly foldedStubs: Map<string, string>
  readonly maxFoldedUnitIndex: number
} {
  const toolTurnIndices: number[] = []
  for (let idx = 0; idx < units.length; idx += 1) {
    if (units[idx]!.kind === 'tool_turn') toolTurnIndices.push(idx)
  }

  const noiseKeep = Math.min(options.keepRecentNoiseTurns ?? DEFAULT_L1_KEEP_RECENT_NOISE_TURNS, options.keepRecentToolTurns)
  const noiseCutoff = Math.max(0, toolTurnIndices.length - noiseKeep)
  const readFileCutoff = Math.max(0, toolTurnIndices.length - options.keepRecentToolTurns)
  let compactedCount = 0
  let maxFoldedUnitIndex = -1
  const foldedStubs = new Map<string, string>()

  const foldPass = (includeReadFile: boolean, cutoff: number): void => {
    for (let t = 0; t < cutoff; t += 1) {
      const unitIndex = toolTurnIndices[t]!
      const unit = units[unitIndex]!
      const assistant = unit.messages[0] as AssistantMessage
      const callById = new Map<string, ToolCall>(assistant.toolCalls.map(c => [c.id, c]))

      for (let m = 1; m < unit.messages.length; m += 1) {
        const msg = unit.messages[m]!
        if (msg.role !== 'tool') continue
        if (msg.result.output.startsWith('[L1 compacted ')) continue
        const call = callById.get(msg.result.callId)
        // Why: read_skill 承载的是当前任务的工作流指令，绝不能被 L1 当成探索噪声折叠引发反复重读。
        if (call?.name === 'read_skill') continue
        const isReadFile = call?.name === 'read_file'
        if (isReadFile && !includeReadFile) continue
        if (!isReadFile && includeReadFile) continue

        const origBytes = Buffer.byteLength(msg.result.output, 'utf8')
        if (origBytes < options.minFoldBytes) continue

        const callLabel = options.redactText(formatCallTarget(call))
        const preview = options.redactText(singleLinePreview(msg.result.output, MAX_STUB_PREVIEW_CHARS))
        const stub = `[L1 compacted ${callLabel} · status=${msg.result.status} · ${origBytes}B -> "${preview}" (如需原文请按路径/行号重新读取)]`
        unit.messages[m] = {
          role: 'tool',
          result: {
            ...msg.result,
            output: stub,
            rawOutput: undefined,
          },
        }
        foldedStubs.set(msg.result.callId, stub)
        if (unitIndex > maxFoldedUnitIndex) maxFoldedUnitIndex = unitIndex
        compactedCount += 1
      }
    }
  }

  // Pass 1：优先折叠超过 noiseKeep 的高噪检索/命令输出
  foldPass(false, noiseCutoff)

  // Pass 2：仅当 Pass 1 后总字节仍超过触发线（或未提供 triggerBytes 时）才折叠更早的 read_file
  const afterPass1Bytes = measureMessagesBytes(units.flatMap(u => u.messages))
  if (options.triggerBytes === undefined || afterPass1Bytes >= options.triggerBytes) {
    foldPass(true, readFileCutoff)
  }

  return { compactedCount, foldedStubs, maxFoldedUnitIndex }
}

/** 构造确定性兜底提要（当未注入摘要器或摘要器超时/报错时使用，绝不丢失关键轨迹轮廓）。 */
export function buildDeterministicFallbackSummary(
  droppedUnits: readonly SemanticUnit[],
  redactText: (text: string) => string,
  existingSummary?: string,
): string {
  const lines: string[] = existingSummary
    ? [existingSummary.trim(), '', '新增被压缩步骤（确定性摘要）：']
    : ['早期对话与探索已按上下文水位自动压缩（确定性摘要）：']
  for (const unit of droppedUnits) {
    if (unit.kind === 'user') {
      const u = unit.messages[0] as Extract<Message, { role: 'system' | 'user' }>
      lines.push(`- 用户请求：${redactText(singleLinePreview(u.content, 120))}`)
    } else if (unit.kind === 'assistant_text') {
      const a = unit.messages[0] as AssistantMessage
      lines.push(`- 助手结论：${redactText(singleLinePreview(a.content, 120))}`)
    } else {
      const a = unit.messages[0] as AssistantMessage
      const callNames = a.toolCalls.map(c => formatCallTarget(c)).join(', ')
      const statuses = unit.messages
        .slice(1)
        .filter((m): m is Extract<Message, { role: 'tool' }> => m.role === 'tool')
        .map(m => m.result.status)
        .join('/')
      lines.push(`- 工具步骤：${redactText(callNames)} (${statuses})`)
    }
    if (lines.length >= 28) {
      lines.push(`- …（其余步骤已省略）`)
      break
    }
  }
  const joined = lines.join('\n')
  return joined.length > MAX_SUMMARY_CHARS ? `${joined.slice(0, MAX_SUMMARY_CHARS)}…` : joined
}

/** 带独立超时的摘要调用封装，确保摘要挂起不会拖死主循环且及时响应父取消信号。 */
async function invokeSummarizerWithTimeout(
  summarizer: ContextSummarizer,
  messages: readonly Message[],
  existingSummary: string | undefined,
  parentSignal: AbortSignal,
  timeoutMs: number,
): Promise<string> {
  parentSignal.throwIfAborted()
  const controller = new AbortController()
  const onParentAbort = () => controller.abort(parentSignal.reason)
  parentSignal.addEventListener('abort', onParentAbort, { once: true })
  const timer = setTimeout(() => controller.abort(new Error('summary_timeout')), timeoutMs)
  try {
    return await summarizer(messages, existingSummary, controller.signal)
  } finally {
    clearTimeout(timer)
    parentSignal.removeEventListener('abort', onParentAbort)
  }
}

/** 计算语义单元前缀的稳定内容哈希（基于原始未折叠单元，确保跨步比对稳定）。 */
function hashUnits(units: readonly SemanticUnit[]): string {
  const hash = createHash('sha256')
  hash.update(JSON.stringify(units.flatMap(u => u.messages)))
  return hash.digest('hex').slice(0, 24)
}

/** 找到 L2 切分点：尽量保留尾部最近 `keepRecentUnits` 个单元，且至少切出 1 个前缀单元。 */
function chooseL2SplitIndex(units: readonly SemanticUnit[], keepRecentUnits: number): number {
  if (units.length <= 1) return 0
  const keep = Math.max(1, keepRecentUnits)
  const rawSplit = Math.max(0, units.length - keep)
  if (rawSplit < 1) return 0

  // 若切分点本身刚好是 user 边界则直接采用，否则保留精确尾部窗口以便充分压低水位
  return rawSplit
}

/**
 * 构造 L2 压缩后的尾部单元列表，确保当前轮原始 `user` 提问始终作为锚点保留在尾部最前端。
 * Why: 若 L2 切分点落在当前轮 `user` 之后（例如单轮超长多步探索），直接丢弃该 `user`
 * 会导致模型看到 `system -> assistant`，削弱指令锚定；原样前置保留该 `user` 单元可 100% 通过配对校验。
 */
function buildTailWithUserAnchor(
  allUnits: readonly SemanticUnit[],
  splitIndex: number,
): SemanticUnit[] {
  const tail = allUnits.slice(splitIndex)
  let lastUserIdx = -1
  for (let i = allUnits.length - 1; i >= 0; i -= 1) {
    if (allUnits[i]!.kind === 'user') {
      lastUserIdx = i
      break
    }
  }
  if (lastUserIdx >= 0 && lastUserIdx < splitIndex) {
    return [allUnits[lastUserIdx]!, ...tail]
  }
  return tail
}

/** 将摘要段落安全附加到 system prompt 尾部，保持所有网关兼容的角色交替顺序。 */
function attachSummaryToSystemPrompt(systemPrompt: string, summary: string | undefined): string {
  if (!summary?.trim()) return systemPrompt
  return `${systemPrompt}\n\n<context_summary>\n${summary.trim()}\n</context_summary>`
}

/** 对仍然超过 maxBytes 的巨型消息做最后防线裁剪，保护运行不断裂。 */
function enforceEmergencyByteCap(
  systemPrompt: string,
  tailUnits: SemanticUnit[],
  maxBytes: number,
  redactText: (text: string) => string,
): Message[] {
  const build = (units: readonly SemanticUnit[]): Message[] => [
    { role: 'system', content: systemPrompt },
    ...units.flatMap(u => u.messages),
  ]

  let current = build(tailUnits)
  if (measureMessagesBytes(current) <= maxBytes) return current

  // 1. 先压缩尾部所有超 512B 的 tool_result
  for (const unit of tailUnits) {
    if (unit.kind !== 'tool_turn') continue
    for (let i = 1; i < unit.messages.length; i += 1) {
      const m = unit.messages[i]!
      if (m.role === 'tool' && Buffer.byteLength(m.result.output, 'utf8') > 512) {
        unit.messages[i] = {
          role: 'tool',
          result: {
            ...m.result,
            output: `[emergency trimmed tool_result: ${redactText(singleLinePreview(m.result.output, 200))}]`,
            rawOutput: undefined,
          },
        }
      }
    }
  }
  current = build(tailUnits)
  if (measureMessagesBytes(current) <= maxBytes) return current

  // 2. 若仍超上限，逐个移除尾部单元中最老的非唯一单元，至少保留最后一个单元
  while (tailUnits.length > 1 && measureMessagesBytes(build(tailUnits)) > maxBytes) {
    tailUnits.shift()
  }
  current = build(tailUnits)
  if (measureMessagesBytes(current) > maxBytes) {
    throw new Error('context_too_large')
  }
  return current
}

/**
 * 执行一次完整的阶梯上下文组装与压缩管线（支持粘性 L2 边界复用）。
 */
export async function assembleManagedContext(
  input: { readonly systemPrompt: string; readonly messages: readonly Message[]; readonly forceCompact?: boolean },
  signal: AbortSignal,
  options: ManagedContextOptions,
  summaryCache: Map<string, string>,
  stickyRef?: { current?: StickyCompactionState },
  stickyL1Ref?: { current?: StickyL1State },
): Promise<{ readonly messages: readonly Message[]; readonly stats: ContextSnapshotStats }> {
  signal.throwIfAborted()

  const forceCompact = Boolean(input.forceCompact)
  const redact = options.redactText ?? (value => value)
  const baseMaxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  const l1TriggerBytes = forceCompact ? 0 : (options.l1TriggerBytes ?? DEFAULT_L1_TRIGGER_BYTES)
  const l1KeepRecentNoiseTurns = forceCompact
    ? 1
    : (options.l1KeepRecentNoiseTurns ?? DEFAULT_L1_KEEP_RECENT_NOISE_TURNS)
  const l1KeepRecentToolTurns = forceCompact
    ? 1
    : (options.l1KeepRecentToolTurns ?? DEFAULT_L1_KEEP_RECENT_TOOL_TURNS)
  const l1MinFoldBytes = forceCompact ? 256 : (options.l1MinFoldBytes ?? DEFAULT_L1_MIN_FOLD_BYTES)
  const l2TriggerBytes = forceCompact
    ? 0
    : Math.min(options.l2TriggerBytes ?? DEFAULT_L2_TRIGGER_BYTES, baseMaxBytes)
  const l2KeepRecentUnits = forceCompact ? 1 : (options.l2KeepRecentUnits ?? DEFAULT_L2_KEEP_RECENT_UNITS)
  const summaryTimeoutMs = options.summaryTimeoutMs ?? DEFAULT_SUMMARY_TIMEOUT_MS

  // 1. 深拷贝并统一脱敏（绝不改写供应商 continuation 不透明对象）
  const cleanSystem = redact(input.systemPrompt)
  const clonedMessages: Message[] = structuredClone([...input.messages]).map((msg) => {
    if (msg.role === 'tool') {
      return {
        role: 'tool',
        result: { ...msg.result, output: redact(msg.result.output), rawOutput: undefined },
      }
    }
    if (msg.role === 'assistant') {
      return { ...msg, content: redact(msg.content) }
    }
    return { ...msg, content: redact(msg.content) }
  })

  const rawFull: Message[] = [{ role: 'system', content: cleanSystem }, ...clonedMessages]
  const rawBytes = measureMessagesBytes(rawFull)
  const messageCountBefore = rawFull.length

  let stage: CompactionStage = 'none'
  let compactedToolResults = 0
  let summarizedMessages = 0
  let cacheHit = false
  let summaryFallback = false

  // 保存原始未折叠语义单元用于粘性前缀哈希比对，避免 L1 折叠导致粘性哈希抖动
  const rawUnits = partitionSemanticUnits(clonedMessages)
  const units = partitionSemanticUnits(structuredClone(clonedMessages))

  // 2. 阶段 L1（粘性批处理 + 高低水位迟滞）：
  // Why: 实测轨迹 #87b72cd4 显示每步滑动折叠 1 条旧 tool_result 会步步击穿供应商 KV Prompt Cache；
  // 先无漂移回放已冻结前缀的存根，只有当当前工作字节再次顶破 l1TriggerBytes 高水位（或 forceCompact）时，
  // 才批量折叠新一批超限旧步并锁定新边界，使中间多步 100% 保持前缀稳定吃满 85%–95% 缓存命中率。
  const existingStickyL1 = stickyL1Ref?.current
  const stickyL1Valid = Boolean(
    existingStickyL1 &&
      existingStickyL1.frozenUnitCount > 0 &&
      existingStickyL1.frozenUnitCount <= rawUnits.length &&
      hashUnits(rawUnits.slice(0, existingStickyL1.frozenUnitCount)) === existingStickyL1.prefixHash,
  )

  if (stickyL1Valid && existingStickyL1) {
    for (let uIdx = 0; uIdx < existingStickyL1.frozenUnitCount; uIdx += 1) {
      const unit = units[uIdx]!
      if (unit.kind !== 'tool_turn') continue
      for (let m = 1; m < unit.messages.length; m += 1) {
        const msg = unit.messages[m]!
        if (msg.role !== 'tool') continue
        const frozenStub = existingStickyL1.stubsByCallId.get(msg.result.callId)
        if (frozenStub !== undefined) {
          unit.messages[m] = {
            role: 'tool',
            result: {
              ...msg.result,
              output: frozenStub,
              rawOutput: undefined,
            },
          }
          compactedToolResults += 1
        }
      }
    }
    if (compactedToolResults > 0) {
      stage = 'l1_micro'
    }
  } else if (stickyL1Ref && existingStickyL1) {
    stickyL1Ref.current = undefined
  }

  const bytesAfterFrozenL1 = measureMessagesBytes([
    { role: 'system', content: cleanSystem },
    ...units.flatMap(u => u.messages),
  ])

  if (forceCompact || bytesAfterFrozenL1 >= l1TriggerBytes) {
    const l1 = applyL1MicroCompaction(units, {
      keepRecentNoiseTurns: l1KeepRecentNoiseTurns,
      keepRecentToolTurns: l1KeepRecentToolTurns,
      minFoldBytes: l1MinFoldBytes,
      triggerBytes: l1TriggerBytes,
      redactText: redact,
    })
    compactedToolResults += l1.compactedCount
    if (compactedToolResults > 0) {
      stage = 'l1_micro'
    }
    if (stickyL1Ref && l1.foldedStubs.size > 0) {
      const mergedStubs = new Map<string, string>(stickyL1Valid && existingStickyL1 ? existingStickyL1.stubsByCallId : undefined)
      for (const [callId, stub] of l1.foldedStubs) {
        mergedStubs.set(callId, stub)
      }
      const nextFrozenCount = Math.max(
        stickyL1Valid && existingStickyL1 ? existingStickyL1.frozenUnitCount : 0,
        l1.maxFoldedUnitIndex + 1,
      )
      stickyL1Ref.current = {
        frozenUnitCount: nextFrozenCount,
        prefixHash: hashUnits(rawUnits.slice(0, nextFrozenCount)),
        stubsByCallId: mergedStubs,
      }
    }
  }

  let workingSystem = cleanSystem
  let activeUnits = [...units]

  // 3. 阶段 L2（粘性边界 + 高低水位迟滞）：
  // 先检查是否已有匹配当前前缀的粘性摘要；若复用粘性摘要后体积低于高水位，零模型调用直接返回！
  // Why: 遇 context_length 触发 forceCompact 时必须跳过低水位复用，强制推进更激进的压缩边界。
  const existingSticky = stickyRef?.current
  const stickyValid = Boolean(
    !forceCompact &&
      existingSticky &&
      existingSticky.compactedUnitCount > 0 &&
      existingSticky.compactedUnitCount < rawUnits.length &&
      hashUnits(rawUnits.slice(0, existingSticky.compactedUnitCount)) === existingSticky.prefixHash,
  )

  let reusableSticky: StickyCompactionState | undefined
  if (stickyValid && existingSticky) {
    reusableSticky = existingSticky
    const stickyTail = buildTailWithUserAnchor(units, existingSticky.compactedUnitCount)
    const stickySystem = attachSummaryToSystemPrompt(cleanSystem, existingSticky.summaryText)
    const stickyBytes = measureMessagesBytes([
      { role: 'system', content: stickySystem },
      ...stickyTail.flatMap(u => u.messages),
    ])

    if (stickyBytes < l2TriggerBytes) {
      workingSystem = stickySystem
      activeUnits = stickyTail
      summarizedMessages = rawUnits.slice(0, existingSticky.compactedUnitCount).flatMap(u => u.messages).length
      cacheHit = true
      summaryFallback = existingSticky.isFallback
      stage = existingSticky.isFallback ? 'l2_fallback_trim' : 'l2_summary'
    }
  } else if (stickyRef && existingSticky) {
    // 对话已切换或重置，清理失效粘性状态
    stickyRef.current = undefined
  }

  // 若未命中粘性低水位复用，且当前体积达到 L2 高水位，则执行首次或增量 L2 摘要并锁定新边界
  const currentBytes = measureMessagesBytes([
    { role: 'system', content: workingSystem },
    ...activeUnits.flatMap(u => u.messages),
  ])

  if (!cacheHit && currentBytes >= l2TriggerBytes && units.length > 1) {
    const splitIndex = chooseL2SplitIndex(units, l2KeepRecentUnits)
    if (splitIndex > 0) {
      const fullPrefixRawUnits = rawUnits.slice(0, splitIndex)
      const fullPrefixHash = hashUnits(fullPrefixRawUnits)
      const incrementalStart =
        reusableSticky && splitIndex > reusableSticky.compactedUnitCount
          ? reusableSticky.compactedUnitCount
          : 0
      const deltaUnits = units.slice(incrementalStart, splitIndex)
      const deltaMessages = deltaUnits.flatMap(u => u.messages)
      const baseSummary = incrementalStart > 0 ? reusableSticky?.summaryText : undefined

      summarizedMessages = fullPrefixRawUnits.flatMap(u => u.messages).length

      let summaryText = summaryCache.get(fullPrefixHash)
      if (summaryText !== undefined) {
        cacheHit = true
        stage = 'l2_summary'
      } else if (options.summarizer) {
        try {
          const generated = await invokeSummarizerWithTimeout(
            options.summarizer,
            deltaMessages,
            baseSummary,
            signal,
            summaryTimeoutMs,
          )
          const cleanGenerated = redact(generated).trim()
          if (!cleanGenerated) {
            throw new Error('empty_summary')
          }
          summaryText =
            cleanGenerated.length > MAX_SUMMARY_CHARS
              ? `${cleanGenerated.slice(0, MAX_SUMMARY_CHARS)}…`
              : cleanGenerated
          summaryCache.set(fullPrefixHash, summaryText)
          stage = 'l2_summary'
        } catch (error) {
          if (signal.aborted) throw error
          summaryFallback = true
          summaryText = buildDeterministicFallbackSummary(deltaUnits, redact, baseSummary)
          stage = 'l2_fallback_trim'
        }
      } else {
        summaryFallback = true
        summaryText = buildDeterministicFallbackSummary(deltaUnits, redact, baseSummary)
        stage = 'l2_fallback_trim'
      }

      if (stickyRef) {
        stickyRef.current = {
          compactedUnitCount: splitIndex,
          prefixHash: fullPrefixHash,
          summaryText,
          isFallback: summaryFallback,
        }
      }

      workingSystem = attachSummaryToSystemPrompt(cleanSystem, summaryText)
      activeUnits = buildTailWithUserAnchor(units, splitIndex)
    }
  }

  // 4. 最终硬字节上限守门（forceCompact 时将有效上限收紧到原体积 60%，保底 8 KiB，确保实质瘦身）
  const maxBytes = forceCompact
    ? Math.min(baseMaxBytes, Math.max(8 * 1024, Math.floor(rawBytes * 0.6)))
    : baseMaxBytes
  const finalMessages = enforceEmergencyByteCap(workingSystem, activeUnits, maxBytes, redact)
  const finalBytes = measureMessagesBytes(finalMessages)

  const stats: ContextSnapshotStats = {
    strategy: 'managed',
    stage,
    rawBytes,
    finalBytes,
    savedBytes: Math.max(0, rawBytes - finalBytes),
    maxBytes,
    messageCountBefore,
    messageCountAfter: finalMessages.length,
    compactedToolResults,
    summarizedMessages,
    cacheHit,
    summaryFallback,
    updatedAt: new Date().toISOString(),
  }

  return { messages: finalMessages, stats }
}
