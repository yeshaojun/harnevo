/**
 * Chat Completions 适配器公开出口：支持 SSE 流式增量聚合与普通 JSON 自动回退。
 * 依赖方向：kernel IR + Cordis + 内置 fetch；不执行工具，不控制 Loop，不自动重试。
 */
import { Service, type Context } from 'cordis'
import {
  ModelError,
  type AssistantMessage,
  type ModelAdapter,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamDelta,
  type PreparedModelCall,
  type ThinkingMode,
} from '../../kernel/index.js'

declare module 'cordis' { interface Context { model: ModelAdapter } }

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
const MAX_REQUEST_BYTES = 4 * 1024 * 1024
const MAX_ERROR_BODY_BYTES = 4 * 1024
const MAX_RETRY_AFTER_MS = 60_000
const CONTEXT_LENGTH_ERROR_PATTERN =
  /(?:context_length_exceeded|maximum context length|too many tokens|prompt is too long|input is too long|request too large|context window|max_prompt_tokens|token limit)/i

/** 当前已验证网关的单模型连接配置，密钥不进入请求快照。 */
export interface ChatModelOptions {
  /** 服务商提供的 API 根地址，保留自定义路径前缀。 */
  baseUrl: string
  /** 仅用于 Authorization 头，不拼入 URL、错误或日志。 */
  apiKey: string
  /** 固定模型 ID。 */
  modelId: string
  /** enabled 时发送的 effort；当前网关实测 high，disabled 时省略字段而非传 none。 */
  reasoningEffort: string
  /** 是否默认请求 SSE 流式响应（默认 true；若服务端返回普通 JSON 会自动无缝兼容）。 */
  stream?: boolean
  /** 可控传输替身；默认使用 Node fetch。 */
  fetch?: typeof fetch
}

/** 将供应商 finish_reason 映射为内核标准语义。 */
function mapFinishReason(raw: unknown): ModelResponse['finishReason'] {
  const reasons: Record<string, ModelResponse['finishReason']> = {
    stop: 'stop',
    tool_calls: 'tool_calls',
    length: 'length',
    content_filter: 'refusal',
  }
  return typeof raw === 'string' ? reasons[raw] ?? 'unknown' : 'unknown'
}

/** 校验并提取合法的非负整数模型用量（含 Prompt Cache 命中读取与写入 Token）。 */
function parseUsage(raw: unknown): ModelResponse['usage'] | undefined {
  const measured = raw as {
    prompt_tokens?: number
    completion_tokens?: number
    prompt_tokens_details?: {
      cached_tokens?: number
      cache_write_tokens?: number
      cache_creation_tokens?: number
    }
    cache_read_input_tokens?: number
    prompt_cache_hit_tokens?: number
    cache_creation_input_tokens?: number
  } | undefined
  if (
    measured &&
    Number.isSafeInteger(measured.prompt_tokens) &&
    Number.isSafeInteger(measured.completion_tokens) &&
    measured.prompt_tokens! >= 0 &&
    measured.completion_tokens! >= 0
  ) {
    const rawCached =
      measured.prompt_tokens_details?.cached_tokens ??
      measured.cache_read_input_tokens ??
      measured.prompt_cache_hit_tokens
    const cachedInputTokens =
      typeof rawCached === 'number' &&
      Number.isSafeInteger(rawCached) &&
      rawCached >= 0 &&
      rawCached <= measured.prompt_tokens!
        ? rawCached
        : undefined
    const rawCacheWrite =
      measured.cache_creation_input_tokens ??
      measured.prompt_tokens_details?.cache_write_tokens ??
      measured.prompt_tokens_details?.cache_creation_tokens
    const cacheCreationInputTokens =
      typeof rawCacheWrite === 'number' &&
      Number.isSafeInteger(rawCacheWrite) &&
      rawCacheWrite >= 0
        ? rawCacheWrite
        : undefined
    return {
      inputTokens: measured.prompt_tokens!,
      outputTokens: measured.completion_tokens!,
      ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
      ...(cacheCreationInputTokens !== undefined ? { cacheCreationInputTokens } : {}),
    }
  }
  return undefined
}

/** 解析 HTTP Retry-After 响应头（支持秒数或 HTTP Date），超范围安全封顶。 */
export function parseRetryAfterMs(headerValue: string | null | undefined, nowMs = Date.now()): number | undefined {
  if (!headerValue) return undefined
  const trimmed = headerValue.trim()
  if (!trimmed) return undefined
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed)
    if (!Number.isFinite(seconds) || seconds < 0) return undefined
    return Math.min(MAX_RETRY_AFTER_MS, Math.round(seconds * 1_000))
  }
  const dateMs = Date.parse(trimmed)
  if (!Number.isFinite(dateMs)) return undefined
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, dateMs - nowMs))
}

/** 有界读取 HTTP 错误响应体用于分类（绝不无限读取或泄露敏感字段）。 */
async function readBoundedErrorBody(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  try {
    while (bytes < MAX_ERROR_BODY_BYTES) {
      const chunk = await reader.read()
      if (chunk.done) break
      const slice = chunk.value.subarray(0, MAX_ERROR_BODY_BYTES - bytes)
      bytes += slice.length
      text += decoder.decode(slice, { stream: true })
    }
    text += decoder.decode()
    await reader.cancel().catch(() => {})
  } catch {
    // 忽略错误体读取异常，退回按状态码分类
  } finally {
    reader.releaseLock()
  }
  return text
}

/** 根据 HTTP 状态码与有限错误体构造结构化 ModelError。 */
function classifyHttpError(status: number, bodyText: string, retryAfterHeader: string | null): ModelError {
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader)
  if (status === 429) {
    return new ModelError('rate_limit', `model_http_${status}`, {
      statusCode: status,
      retryable: true,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    })
  }
  if (status === 408 || status === 500 || status === 502 || status === 503 || status === 504 || status === 529) {
    return new ModelError('server_error', `model_http_${status}`, {
      statusCode: status,
      retryable: true,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    })
  }
  if (status === 413 || ((status === 400 || status === 422) && CONTEXT_LENGTH_ERROR_PATTERN.test(bodyText))) {
    return new ModelError('context_length', `model_context_length_${status}`, {
      statusCode: status,
      retryable: false,
    })
  }
  if (status === 401 || status === 403) {
    return new ModelError('auth', `model_http_${status}`, {
      statusCode: status,
      retryable: false,
    })
  }
  if (status >= 400 && status < 500) {
    return new ModelError('bad_request', `model_http_${status}`, {
      statusCode: status,
      retryable: false,
    })
  }
  return new ModelError('unknown', `model_http_${status}`, {
    statusCode: status,
    retryable: status >= 500,
  })
}

/** 当前网关的原生思考映射；不把该规则推广到所有兼容服务。 */
export class OpenAIChatModel extends Service implements ModelAdapter {
  readonly thinkingModes: readonly ThinkingMode[] = ['enabled', 'disabled']
  readonly modelId: string
  private readonly endpoint: URL
  private readonly useStream: boolean

  constructor(ctx: Context, private readonly options: ChatModelOptions) {
    super(ctx, 'model')
    this.modelId = options.modelId
    this.useStream = options.stream ?? true
    this.endpoint = new URL(options.baseUrl)
    if (this.endpoint.protocol !== 'https:' || this.endpoint.username || this.endpoint.password || this.endpoint.search || this.endpoint.hash) throw new Error('model_endpoint_invalid')
    if (!options.apiKey.trim() || !options.modelId.trim() || !['low', 'medium', 'high', 'max'].includes(options.reasoningEffort)) throw new Error('model_config_invalid')
    if (!/\/chat\/completions\/?$/.test(this.endpoint.pathname)) this.endpoint.pathname = this.endpoint.pathname.replace(/\/+$/, '') + '/chat/completions'
  }

  /** 冻结实际发送内容，发送动作在轨迹追加成功之后由内核触发。 */
  async prepare(request: ModelRequest, signal: AbortSignal): Promise<PreparedModelCall> {
    signal.throwIfAborted()
    const messages = request.messages.map(message => {
      if (message.role === 'tool') return { role: 'tool', tool_call_id: message.result.callId, content: message.result.output }
      if (message.role !== 'assistant') return { role: message.role, content: message.content }
      const continuation = message.continuation
      if (continuation && continuation.provider !== `openai-chat:${this.modelId}`) throw new Error('foreign_model_state')
      const state = continuation?.data as { reasoning_content?: string } | undefined
      return {
        role: 'assistant', content: message.content || null,
        ...(typeof state?.reasoning_content === 'string' ? { reasoning_content: state.reasoning_content } : {}),
        ...(message.toolCalls.length ? { tool_calls: message.toolCalls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) } : {}),
      }
    })
    const payload = {
      model: this.modelId,
      messages,
      stream: this.useStream,
      ...(this.useStream ? { stream_options: { include_usage: true } } : {}),
      max_tokens: request.maxOutputTokens,
      ...(request.tools.length ? { tools: request.tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema } })) } : {}),
      ...(request.thinking === 'enabled' ? { reasoning_effort: this.options.reasoningEffort, include_reasoning: true } : {}),
    }
    const body = JSON.stringify(payload)
    if (Buffer.byteLength(body) > MAX_REQUEST_BYTES) {
      throw new ModelError('context_length', 'model_request_too_large', { retryable: false })
    }

    return {
      snapshot: JSON.parse(body) as Record<string, unknown>,
      invoke: async (invokeSignal, onDelta) => {
        let response: Response
        try {
          response = await (this.options.fetch ?? fetch)(this.endpoint, {
            method: 'POST',
            redirect: 'error',
            signal: invokeSignal,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.options.apiKey}` },
            body,
          })
        } catch (error) {
          if (invokeSignal.aborted) throw error
          throw new ModelError('network', 'model_network_error', { retryable: true, cause: error })
        }
        if (!response.ok) {
          const errorBody = await readBoundedErrorBody(response)
          throw classifyHttpError(response.status, errorBody, response.headers.get('retry-after'))
        }
        const reader = response.body?.getReader()
        if (!reader) {
          throw new ModelError('stream_interrupted', 'model_response_empty', {
            retryable: true,
            partialStreamEmitted: false,
          })
        }

        const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
        if (contentType.includes('text/event-stream')) {
          return this.consumeSseStream(reader, invokeSignal, onDelta)
        }

        // 兼容返回完整 JSON 的网关或测试替身
        const decoder = new TextDecoder()
        let text = ''
        let bytes = 0
        try {
          while (true) {
            const chunk = await reader.read()
            if (chunk.done) break
            bytes += chunk.value.length
            if (bytes > MAX_RESPONSE_BYTES) {
              await reader.cancel()
              throw new Error('model_response_too_large')
            }
            text += decoder.decode(chunk.value, { stream: true })
          }
          text += decoder.decode()
        } catch (error) {
          if (invokeSignal.aborted) throw error
          if (error instanceof Error && error.message === 'model_response_too_large') throw error
          throw new ModelError('stream_interrupted', 'model_response_read_failed', {
            retryable: true,
            partialStreamEmitted: false,
            cause: error,
          })
        } finally {
          reader.releaseLock()
        }
        const decoded = this.decode(JSON.parse(text) as Record<string, unknown>)
        // 非流回退时也通知正文（若外层只监听流式增量可保持一致）
        if (decoded.message.content && decoded.message.toolCalls.length === 0) {
          onDelta?.({ type: 'text', text: decoded.message.content })
        }
        return decoded
      },
    }
  }

  /** 逐帧消费 OpenAI Chat Completions SSE 流，增量回调正文并完整聚合工具调用与 usage。 */
  private async consumeSseStream(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    signal: AbortSignal,
    onDelta?: (delta: ModelStreamDelta) => void,
  ): Promise<ModelResponse> {
    const decoder = new TextDecoder()
    let buffer = ''
    let bytes = 0
    let content = ''
    let reasoningContent = ''
    let hasReasoning = false
    let emittedTextDelta = false
    let finishReason = 'unknown' as ModelResponse['finishReason']
    let usage: ModelResponse['usage'] | undefined
    const toolAcc = new Map<number, { id: string; type: string; name: string; arguments: string }>()

    const handleFrame = (rawData: string): void => {
      const trimmed = rawData.trim()
      if (!trimmed || trimmed === '[DONE]') return
      const frame = JSON.parse(trimmed) as Record<string, unknown>

      const frameUsage = parseUsage(frame.usage)
      if (frameUsage) usage = frameUsage

      const choices = frame.choices as Array<Record<string, unknown>> | undefined
      const choice = choices?.[0]
      if (!choice) return

      if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
        finishReason = mapFinishReason(choice.finish_reason)
      }

      const delta = (choice.delta ?? choice.message) as Record<string, unknown> | undefined
      if (!delta || typeof delta !== 'object') return

      if (typeof delta.content === 'string' && delta.content.length > 0) {
        content += delta.content
        if (onDelta) emittedTextDelta = true
        onDelta?.({ type: 'text', text: delta.content })
      }
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
        hasReasoning = true
        reasoningContent += delta.reasoning_content
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const item of delta.tool_calls as Array<Record<string, unknown>>) {
          const index = typeof item.index === 'number' && Number.isSafeInteger(item.index) ? item.index : toolAcc.size
          const existing = toolAcc.get(index) ?? { id: '', type: 'function', name: '', arguments: '' }
          if (typeof item.id === 'string' && item.id) existing.id = item.id
          if (typeof item.type === 'string' && item.type) existing.type = item.type
          const fn = item.function as Record<string, unknown> | undefined
          if (fn && typeof fn === 'object') {
            if (typeof fn.name === 'string' && fn.name) existing.name += fn.name
            if (typeof fn.arguments === 'string' && fn.arguments) existing.arguments += fn.arguments
          }
          toolAcc.set(index, existing)
        }
      }
    }

    try {
      while (true) {
        signal.throwIfAborted()
        const chunk = await reader.read()
        if (chunk.done) break
        bytes += chunk.value.length
        if (bytes > MAX_RESPONSE_BYTES) {
          await reader.cancel()
          throw new Error('model_response_too_large')
        }
        buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r\n/g, '\n')
        let sep = buffer.indexOf('\n')
        while (sep !== -1) {
          const line = buffer.slice(0, sep)
          buffer = buffer.slice(sep + 1)
          if (line.startsWith('data:')) {
            handleFrame(line.slice(5))
          }
          sep = buffer.indexOf('\n')
        }
      }
      buffer += decoder.decode().replace(/\r\n/g, '\n')
      for (const line of buffer.split('\n')) {
        if (line.startsWith('data:')) {
          handleFrame(line.slice(5))
        }
      }
    } catch (error) {
      if (signal.aborted) throw error
      if (error instanceof Error && error.message === 'model_response_too_large') throw error
      throw new ModelError('stream_interrupted', 'model_stream_interrupted', {
        retryable: !emittedTextDelta,
        partialStreamEmitted: emittedTextDelta,
        cause: error,
      })
    } finally {
      reader.releaseLock()
    }

    const orderedCalls = [...toolAcc.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, call]) => call)

    const parsedCalls =
      finishReason === 'length'
        ? []
        : orderedCalls.map((call) => {
            if (call.type !== 'function' || !call.id || !call.name) {
              throw new Error('model_call_invalid')
            }
            const rawArgs = call.arguments.trim() || '{}'
            return {
              id: call.id,
              name: call.name,
              arguments: JSON.parse(rawArgs) as unknown,
            }
          })

    if (finishReason === 'unknown') {
      finishReason = parsedCalls.length > 0 ? 'tool_calls' : content.length > 0 ? 'stop' : 'unknown'
    }

    const assistant: AssistantMessage = {
      role: 'assistant',
      content,
      toolCalls: parsedCalls,
      ...(hasReasoning ? { continuation: { provider: `openai-chat:${this.modelId}`, data: { reasoning_content: reasoningContent } } } : {}),
    }

    return {
      message: assistant,
      finishReason,
      ...(usage ? { usage } : {}),
    }
  }

  private decode(data: Record<string, unknown>): ModelResponse {
    const choice = (data.choices as Array<Record<string, unknown>> | undefined)?.[0]
    const message = choice?.message as Record<string, unknown> | undefined
    if (!message || (message.content !== null && typeof message.content !== 'string')) throw new Error('model_response_invalid')
    const finishReason = mapFinishReason(choice?.finish_reason)
    const rawCalls = message.tool_calls
    if (rawCalls !== undefined && !Array.isArray(rawCalls)) throw new Error('model_calls_invalid')
    const assistant: AssistantMessage = {
      role: 'assistant', content: typeof message.content === 'string' ? message.content : '',
      toolCalls: finishReason === 'length' ? [] : (rawCalls ?? []).map((call: { id: string; type: string; function: { name: string; arguments: string } }) => {
        if (call.type !== 'function' || typeof call.function?.arguments !== 'string') throw new Error('model_call_invalid')
        return { id: call.id, name: call.function.name, arguments: JSON.parse(call.function.arguments) as unknown }
      }),
      ...(typeof message.reasoning_content === 'string' ? { continuation: { provider: `openai-chat:${this.modelId}`, data: { reasoning_content: message.reasoning_content } } } : {}),
    }
    const usage = parseUsage(data.usage)
    return { message: assistant, finishReason, ...(usage ? { usage } : {}), rawResponse: data }
  }
}
