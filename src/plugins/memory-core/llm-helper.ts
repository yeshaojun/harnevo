/**
 * 面向记忆模块的轻量模型调用与结构化 JSON 解析辅助。
 *
 * 职责：复用 Harnevo 现有 `ModelAdapter` 端口执行记忆巩固与 Mind 推理，
 * 在模型支持时自动关闭原生思考（`thinking: 'disabled'`）以压低在线延迟，并提供鲁棒 JSON 抽取。
 * 边界与依赖方向：仅依赖 `kernel` 公开出口，不直接依赖具体供应商 SDK。
 */

import type { ModelAdapter, ModelUsage } from '../../kernel/index.js'

/** 单次记忆辅助模型调用入参。 */
export interface MemoryModelCallOptions {
  readonly systemPrompt: string
  readonly userPrompt: string
  readonly maxOutputTokens?: number
  /** 在模型支持时默认关闭原生思考以控制延迟，默认 true。 */
  readonly preferDisableThinking?: boolean
  readonly signal: AbortSignal
}

/** 单次记忆辅助模型调用返回。 */
export interface MemoryModelCallResult {
  readonly text: string
  readonly usage?: ModelUsage
  readonly latencyMs: number
}

/**
 * 复用现有 `ModelAdapter` 发起无工具单步文本/JSON 生成请求。
 */
export async function invokeMemoryModel(
  model: ModelAdapter,
  options: MemoryModelCallOptions,
): Promise<MemoryModelCallResult> {
  const startedAt = Date.now()
  const preferDisableThinking = options.preferDisableThinking ?? true
  const disableThinking = preferDisableThinking && model.thinkingModes.includes('disabled')

  const prepared = await model.prepare(
    {
      messages: [
        { role: 'system', content: options.systemPrompt },
        { role: 'user', content: options.userPrompt },
      ],
      tools: [],
      ...(disableThinking ? { thinking: 'disabled' as const } : {}),
      maxOutputTokens: options.maxOutputTokens ?? 1536,
    },
    options.signal,
  )

  const response = await prepared.invoke(options.signal)
  return {
    text: response.message.content.trim(),
    ...(response.usage ? { usage: response.usage } : {}),
    latencyMs: Date.now() - startedAt,
  }
}

/**
 * 从模型输出文本中稳健提取顶层 JSON 对象（自动剥离 Markdown 代码围栏与前后解释文字）。
 * 解析失败时返回 null，由调用方触发 Fail-Safe 降级，绝不抛未捕获异常。
 */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  const tryParse = (candidate: string): Record<string, unknown> | null => {
    try {
      const parsed: unknown = JSON.parse(candidate)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
      return null
    } catch {
      return null
    }
  }

  // 1. 直接解析
  const direct = tryParse(trimmed)
  if (direct) return direct

  // 2. 尝试提取 ```json ... ``` 或 ``` ... ``` 代码块
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenceMatch?.[1]) {
    const fenced = tryParse(fenceMatch[1].trim())
    if (fenced) return fenced
  }

  // 3. 扫描最外层平衡花括号，容忍模型在 JSON 前后附加说明文本
  const firstBrace = trimmed.indexOf('{')
  if (firstBrace === -1) return null

  let depth = 0
  let inString = false
  let escaped = false
  for (let i = firstBrace; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        const slice = trimmed.slice(firstBrace, i + 1)
        const parsed = tryParse(slice)
        if (parsed) return parsed
        break
      }
    }
  }

  return null
}

/** 合并多次辅助模型调用的用量；若全部缺失返回 undefined。 */
export function mergeOptionalUsage(
  a: ModelUsage | undefined,
  b: ModelUsage | undefined,
): ModelUsage | undefined {
  if (!a) return b
  if (!b) return a
  const cachedInputTokens =
    a.cachedInputTokens !== undefined || b.cachedInputTokens !== undefined
      ? (a.cachedInputTokens ?? 0) + (b.cachedInputTokens ?? 0)
      : undefined
  const cacheCreationInputTokens =
    a.cacheCreationInputTokens !== undefined || b.cacheCreationInputTokens !== undefined
      ? (a.cacheCreationInputTokens ?? 0) + (b.cacheCreationInputTokens ?? 0)
      : undefined
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cacheCreationInputTokens !== undefined ? { cacheCreationInputTokens } : {}),
  }
}
