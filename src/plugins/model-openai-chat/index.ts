/**
 * Chat Completions 适配器公开出口：编码/发送一次请求，归一化完整响应。
 * 依赖方向：kernel IR + Cordis + 内置 fetch；不执行工具，不控制 Loop，不自动重试。
 */
import { Service, type Context } from 'cordis'
import type { AssistantMessage, ModelAdapter, ModelRequest, ModelResponse, PreparedModelCall, ThinkingMode } from '../../kernel/index.js'

declare module 'cordis' { interface Context { model: ModelAdapter } }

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
  /** 可控传输替身；默认使用 Node fetch。 */
  fetch?: typeof fetch
}

/** 当前网关的原生思考映射；不把该规则推广到所有兼容服务。 */
export class OpenAIChatModel extends Service implements ModelAdapter {
  readonly thinkingModes: readonly ThinkingMode[] = ['enabled', 'disabled']
  readonly modelId: string
  private readonly endpoint: URL

  constructor(ctx: Context, private readonly options: ChatModelOptions) {
    super(ctx, 'model')
    this.modelId = options.modelId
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
      model: this.modelId, messages, stream: false, max_tokens: request.maxOutputTokens,
      ...(request.tools.length ? { tools: request.tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema } })) } : {}),
      ...(request.thinking === 'enabled' ? { reasoning_effort: this.options.reasoningEffort, include_reasoning: true } : {}),
    }
    const body = JSON.stringify(payload)
    if (Buffer.byteLength(body) > 256 * 1024) throw new Error('model_request_too_large')
    return {
      snapshot: JSON.parse(body) as Record<string, unknown>,
      invoke: async invokeSignal => {
        const response = await (this.options.fetch ?? fetch)(this.endpoint, {
          method: 'POST', redirect: 'error', signal: invokeSignal,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.options.apiKey}` }, body,
        })
        if (!response.ok) { await response.body?.cancel(); throw new Error(`model_http_${response.status}`) }
        const reader = response.body?.getReader()
        if (!reader) throw new Error('model_response_empty')
        const decoder = new TextDecoder()
        let text = '', bytes = 0
        try {
          while (true) {
            const chunk = await reader.read()
            if (chunk.done) break
            bytes += chunk.value.length
            if (bytes > 2 * 1024 * 1024) { await reader.cancel(); throw new Error('model_response_too_large') }
            text += decoder.decode(chunk.value, { stream: true })
          }
          text += decoder.decode()
        } finally { reader.releaseLock() }
        return this.decode(JSON.parse(text) as Record<string, unknown>)
      },
    }
  }

  private decode(data: Record<string, unknown>): ModelResponse {
    const choice = (data.choices as Array<Record<string, unknown>> | undefined)?.[0]
    const message = choice?.message as Record<string, unknown> | undefined
    if (!message || (message.content !== null && typeof message.content !== 'string')) throw new Error('model_response_invalid')
    const reasons: Record<string, ModelResponse['finishReason']> = { stop: 'stop', tool_calls: 'tool_calls', length: 'length', content_filter: 'refusal' }
    const finishReason = typeof choice?.finish_reason === 'string' ? reasons[choice.finish_reason] ?? 'unknown' : 'unknown'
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
    const measured = data.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined
    const validUsage = measured && Number.isSafeInteger(measured.prompt_tokens) && Number.isSafeInteger(measured.completion_tokens) && measured.prompt_tokens! >= 0 && measured.completion_tokens! >= 0
    return { message: assistant, finishReason, ...(validUsage ? { usage: { inputTokens: measured.prompt_tokens!, outputTokens: measured.completion_tokens! } } : {}), rawResponse: data }
  }
}
