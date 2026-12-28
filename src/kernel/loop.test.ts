/**
 * 最小 Loop 行为契约（Slice 1B）。
 *
 * 职责：用可控端口表达用户确认的原生思考、简单结束和运行底线。
 * 边界：不访问真实模型/文件，不测试内部函数拆分；不含规划路由或周期检测。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  aggregateModelUsage,
  runLoop,
  summarizeTokenUsage,
  type LoopOptions,
  type LoopPorts,
  type LoopTraceRecord,
  type Message,
  type ModelRequest,
  type ModelResponse,
  type ThinkingMode,
  type ToolCall,
  type ToolResult,
} from './index.js'

const options: LoopOptions = {
  systemPrompt: '只根据已取得的仓库证据回答。',
  budget: {
    maxSteps: 8,
    maxDurationMs: 120_000,
    modelTimeoutMs: 60_000,
    toolTimeoutMs: 5_000,
    maxOutputTokens: 1_024,
    maxTotalTokens: 20_000,
    maxToolOutputBytes: 16_384,
  },
}

function answer(content = '当前只有工程脚手架。'): ModelResponse {
  return {
    message: { role: 'assistant', content, toolCalls: [] },
    finishReason: 'stop',
    usage: { inputTokens: 40, outputTokens: 10 },
  }
}

function call(id = 'read-1', path = 'README.md'): ToolCall {
  return { id, name: 'read_file', arguments: { path } }
}

function toolRequest(calls: readonly ToolCall[] = [call()]): ModelResponse {
  return {
    message: { role: 'assistant', content: '先读取仓库说明。', toolCalls: calls },
    finishReason: 'tool_calls',
    usage: { inputTokens: 30, outputTokens: 10 },
  }
}

/** 内存测试替身；仅按脚本回应，不实现循环、参数校验或结束策略。 */
function harness(
  responses: readonly ModelResponse[] = [answer()],
  thinkingModes: readonly ThinkingMode[] = ['enabled', 'disabled'],
) {
  const queue = [...responses]
  const requests: ModelRequest[] = []
  const records: LoopTraceRecord[] = []
  const order: string[] = []
  const invoke = vi.fn(async (_signal: AbortSignal): Promise<ModelResponse> => {
    order.push('invoke')
    const response = queue.shift()
    if (!response) throw new Error('Scripted responses exhausted')
    return response
  })
  const prepare = vi.fn(async (request: ModelRequest, _signal: AbortSignal) => {
    const snapshot = structuredClone(request)
    requests.push(snapshot)
    return { snapshot: { model: 'scripted', ...snapshot }, invoke }
  })
  const assemble = vi.fn(async (
    input: { systemPrompt: string; messages: readonly Message[] },
    _signal: AbortSignal,
  ): Promise<readonly Message[]> => [
    { role: 'system', content: input.systemPrompt },
    ...structuredClone(input.messages),
  ])
  const execute = vi.fn(async (
    toolCall: ToolCall,
    _signal: AbortSignal,
    _maxOutputBytes: number,
  ): Promise<ToolResult> => ({
    callId: toolCall.id,
    status: 'success',
    output: 'README: 阶段 0 脚手架就绪。',
  }))
  const append = vi.fn(async (record: LoopTraceRecord) => {
    records.push(structuredClone(record))
    order.push(record.type)
  })
  const ports: LoopPorts = {
    context: { assemble },
    model: { modelId: 'scripted', thinkingModes, prepare },
    tools: {
      definitions: [{
        name: 'read_file',
        description: '读取工作区内文件。',
        inputSchema: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
      }],
      execute,
    },
    trace: { append },
  }
  return { ports, requests, records, order, prepare, invoke, assemble, execute, append }
}

afterEach(() => vi.useRealTimers())

describe('kernel/loop · minimal contracts', () => {
  it('assembles context and completes a direct answer with one model request', async () => {
    const h = harness()
    const result = await runLoop('当前实现到哪一步？', h.ports, options)

    expect(result).toMatchObject({ stopReason: 'completed', output: answer().message.content })
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0]?.messages).toEqual([
      { role: 'system', content: options.systemPrompt },
      { role: 'user', content: '当前实现到哪一步？' },
    ])
    expect(h.execute).not.toHaveBeenCalled()
  })

  it.each(['enabled', 'disabled'] as const)('passes native thinking=%s without an extra planning call', async (thinking) => {
    const h = harness()
    const result = await runLoop('说明当前状态', h.ports, { ...options, thinking })

    expect(result.stopReason).toBe('completed')
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0]?.thinking).toBe(thinking)
  })

  it('keeps unspecified thinking at the model default', async () => {
    const h = harness()
    await runLoop('说明当前状态', h.ports, options)
    expect(h.requests[0]?.thinking).toBeUndefined()
  })

  it('rejects unsupported explicit thinking before a model request', async () => {
    const h = harness([answer()], [])
    const result = await runLoop('说明当前状态', h.ports, { ...options, thinking: 'enabled' })

    expect(result).toMatchObject({ stopReason: 'error', detail: 'unsupported_thinking' })
    expect(h.prepare).not.toHaveBeenCalled()
    expect(h.invoke).not.toHaveBeenCalled()
  })

  it('returns tool results in order and preserves opaque model state for the next request', async () => {
    const initial = toolRequest([call('read-1'), call('read-2', 'package.json')])
    const continuation = { provider: 'scripted', data: { signature: 'opaque-test-state' } }
    const first = { ...initial, message: { ...initial.message, continuation } }
    const h = harness([first, answer()])
    const result = await runLoop('阅读仓库说明', h.ports, { ...options, thinking: 'enabled' })

    expect(result.stopReason).toBe('completed')
    expect(h.requests).toHaveLength(2)
    expect(h.requests.every((request) => request.thinking === 'enabled')).toBe(true)
    const messages = h.requests[1]?.messages ?? []
    expect(messages[2]).toEqual(first.message)
    expect(messages.slice(3)).toEqual([
      { role: 'tool', result: { callId: 'read-1', status: 'success', output: 'README: 阶段 0 脚手架就绪。' } },
      { role: 'tool', result: { callId: 'read-2', status: 'success', output: 'README: 阶段 0 脚手架就绪。' } },
    ])
    expect(h.execute.mock.calls.map(([toolCall]) => toolCall.id)).toEqual(['read-1', 'read-2'])
    expect(h.execute.mock.calls.every(([, , limit]) => limit === options.budget.maxToolOutputBytes)).toBe(true)
  })

  it('returns a thrown tool error under the original call id and allows model correction', async () => {
    const h = harness([toolRequest(), answer('文件读取失败，当前证据不足。')])
    h.execute.mockRejectedValueOnce(new Error('file_not_found'))
    const result = await runLoop('读取 README', h.ports, options)

    expect(result.stopReason).toBe('completed')
    expect(h.requests[1]?.messages).toContainEqual({
      role: 'tool',
      result: { callId: 'read-1', status: 'error', output: expect.stringContaining('file_not_found') },
    })
  })

  it('rejects duplicate call ids before executing their batch', async () => {
    const h = harness([toolRequest([call(), call()])])
    const result = await runLoop('读取 README', h.ports, options)
    expect(result).toMatchObject({ stopReason: 'error', detail: 'invalid_tool_calls' })
    expect(h.execute).not.toHaveBeenCalled()
  })

  it('rejects a mismatched tool result instead of sending broken history', async () => {
    const h = harness([toolRequest(), answer()])
    h.execute.mockResolvedValueOnce({ callId: 'unrelated', status: 'success', output: 'data' })
    const result = await runLoop('读取 README', h.ports, options)
    expect(result).toMatchObject({ stopReason: 'error', detail: 'tool_result_mismatch' })
    expect(h.requests).toHaveLength(1)
  })

  it.each([
    ['length', 'model_truncated'],
    ['refusal', 'model_refused'],
    ['unknown', 'invalid_model_response'],
  ] as const)('does not complete or execute tools on finishReason=%s', async (finishReason, detail) => {
    const h = harness([{ ...toolRequest(), finishReason }])
    const result = await runLoop('读取 README', h.ports, options)
    expect(result).toMatchObject({ stopReason: 'error', detail })
    expect(h.execute).not.toHaveBeenCalled()
  })

  it('does not treat reasoning summary without final text as a completed answer', async () => {
    const h = harness([{ ...answer('   '), reasoningSummary: '需要先查看仓库。' }])
    const result = await runLoop('说明当前状态', h.ports, options)
    expect(result).toMatchObject({ stopReason: 'error', detail: 'invalid_model_response' })
    expect(h.requests).toHaveLength(1)
  })

  it('returns a model failure without automatic retry', async () => {
    const h = harness()
    h.invoke.mockRejectedValue(new Error('provider unavailable'))
    const result = await runLoop('说明当前状态', h.ports, options)
    expect(result).toMatchObject({ stopReason: 'error', detail: 'model_failed' })
    expect(result.usage).toBeUndefined()
    expect(h.invoke).toHaveBeenCalledTimes(1)
  })

  it('allows a final answer on the last permitted model attempt', async () => {
    const h = harness()
    const result = await runLoop('说明当前状态', h.ports, {
      ...options, budget: { ...options.budget, maxSteps: 1 },
    })
    expect(result.stopReason).toBe('completed')
    expect(h.requests).toHaveLength(1)
  })

  it('bounds repeated tool cycles by steps without a detector or recovery request', async () => {
    const batch = (round: number) => toolRequest([
      call(`a-${round}`, 'A.md'), call(`b-${round}`, 'B.md'), call(`c-${round}`, 'C.md'),
    ])
    const h = harness([batch(1), batch(2), batch(3)])
    const result = await runLoop('执行复杂任务', h.ports, {
      ...options, budget: { ...options.budget, maxSteps: 3 },
    })

    expect(result.stopReason).toBe('max_steps')
    expect(h.requests).toHaveLength(3)
    expect(h.execute).toHaveBeenCalledTimes(6)
    expect(h.records.filter((record) => record.type === 'tool_result').map((record) => record.result.status))
      .toEqual(['success', 'success', 'success', 'success', 'success', 'success', 'not_executed', 'not_executed', 'not_executed'])
  })

  it('stops on measured total usage exceeding the budget, retaining partial output', async () => {
    const h = harness([answer('部分结果')])
    const result = await runLoop('说明当前状态', h.ports, {
      ...options, budget: { ...options.budget, maxTotalTokens: 49, maxOutputTokens: 10 },
    })
    expect(result).toMatchObject({ stopReason: 'budget_exceeded', output: '部分结果' })
    expect(h.invoke).toHaveBeenCalledTimes(1)
  })

  it('keeps missing usage unknown on a final answer', async () => {
    const response = answer()
    const h = harness([{ message: response.message, finishReason: response.finishReason }])
    const result = await runLoop('说明当前状态', h.ports, options)
    expect(result.stopReason).toBe('completed')
    expect(result.usage).toBeUndefined()
  })

  it('does not continue tools or model calls when usage is missing before another step', async () => {
    const response = toolRequest()
    const h = harness([{ message: response.message, finishReason: response.finishReason }, answer()])
    const result = await runLoop('读取 README', h.ports, options)
    expect(result).toMatchObject({ stopReason: 'error', detail: 'usage_unavailable' })
    expect(h.invoke).toHaveBeenCalledTimes(1)
    expect(h.execute).not.toHaveBeenCalled()
  })

  it('does not start work for an already cancelled run', async () => {
    const h = harness()
    const controller = new AbortController()
    controller.abort()
    const result = await runLoop('说明当前状态', h.ports, { ...options, signal: controller.signal })
    expect(result.stopReason).toBe('cancelled')
    expect(h.assemble).not.toHaveBeenCalled()
    expect(h.prepare).not.toHaveBeenCalled()
  })

  it('propagates cancellation to an in-flight model request', async () => {
    const h = harness()
    const controller = new AbortController()
    let modelSignal: AbortSignal | undefined
    h.invoke.mockImplementationOnce(async (signal) => {
      modelSignal = signal
      controller.abort()
      throw new Error('request aborted')
    })
    const result = await runLoop('说明当前状态', h.ports, { ...options, signal: controller.signal })
    expect(result.stopReason).toBe('cancelled')
    expect(modelSignal?.aborted).toBe(true)
    expect(h.execute).not.toHaveBeenCalled()
  })

  it('propagates cancellation to a tool and stops the remaining batch', async () => {
    const h = harness([toolRequest([call('read-1'), call('read-2')]), answer()])
    const controller = new AbortController()
    let toolSignal: AbortSignal | undefined
    h.execute.mockImplementationOnce(async (_call, signal) => {
      toolSignal = signal
      controller.abort()
      throw new Error('tool interrupted')
    })
    const result = await runLoop('读取 README', h.ports, { ...options, signal: controller.signal })

    expect(result.stopReason).toBe('cancelled')
    expect(toolSignal?.aborted).toBe(true)
    expect(h.execute).toHaveBeenCalledTimes(1)
    expect(h.invoke).toHaveBeenCalledTimes(1)
    expect(h.records).toContainEqual(expect.objectContaining({
      type: 'tool_result',
      result: { callId: 'read-2', status: 'not_executed', output: expect.any(String) },
    }))
  })

  it('bounds unresponsive context assembly by the total deadline', async () => {
    vi.useFakeTimers()
    const h = harness()
    h.assemble.mockImplementationOnce(() => new Promise<readonly Message[]>(() => {}))
    const pending = runLoop('说明当前状态', h.ports, {
      ...options, budget: { ...options.budget, maxDurationMs: 10 },
    }).then((value) => ({ value }), (error: unknown) => ({ error }))
    await vi.advanceTimersByTimeAsync(11)
    expect(await pending).toMatchObject({ value: { stopReason: 'timeout' } })
    expect(h.prepare).not.toHaveBeenCalled()
  })

  it.each(['maxDurationMs', 'modelTimeoutMs'] as const)('stops waiting and aborts on %s', async (limit) => {
    vi.useFakeTimers()
    const h = harness()
    let modelSignal: AbortSignal | undefined
    h.invoke.mockImplementationOnce((signal) => {
      modelSignal = signal
      return new Promise<ModelResponse>(() => {})
    })
    // Why: 立即收集两种结局，避免入口尚未实现时在推进虚拟时钟期间产生未处理拒绝。
    const pending = runLoop('说明当前状态', h.ports, {
      ...options, budget: { ...options.budget, [limit]: 10 },
    }).then((value) => ({ value }), (error: unknown) => ({ error }))
    await vi.advanceTimersByTimeAsync(11)
    expect(await pending).toMatchObject({ value: { stopReason: 'timeout' } })
    expect(modelSignal?.aborted).toBe(true)
  })

  it('retains unknown tool outcome when timeout only stops waiting', async () => {
    vi.useFakeTimers()
    const h = harness([toolRequest(), answer('读取超时，无法确认。')])
    let toolSignal: AbortSignal | undefined
    h.execute.mockImplementationOnce((_call, signal) => {
      toolSignal = signal
      return new Promise<ToolResult>(() => {})
    })
    const pending = runLoop('读取 README', h.ports, {
      ...options, budget: { ...options.budget, toolTimeoutMs: 10 },
    }).then((value) => ({ value }), (error: unknown) => ({ error }))
    await vi.advanceTimersByTimeAsync(11)

    expect(await pending).toMatchObject({ value: { stopReason: 'completed' } })
    expect(toolSignal?.aborted).toBe(true)
    expect(h.requests[1]?.messages).toContainEqual({
      role: 'tool', result: { callId: 'read-1', status: 'unknown', output: expect.stringContaining('tool_timeout') },
    })
  })

  it('stops on request snapshot recording failure before invoking the model', async () => {
    const h = harness()
    h.append.mockImplementation(async (record) => {
      if (record.type === 'model_request') throw new Error('disk full')
    })
    const result = await runLoop('说明当前状态', h.ports, options)
    expect(result).toMatchObject({ stopReason: 'error', detail: 'trace_failed' })
    expect(h.invoke).not.toHaveBeenCalled()
  })

  it('retains measured usage if recording the response fails', async () => {
    const h = harness()
    h.append.mockImplementation(async record => {
      if (record.type === 'model_response') throw new Error('disk full')
    })
    const result = await runLoop('hello', h.ports, options)
    expect(result).toMatchObject({ stopReason: 'error', detail: 'trace_failed', usage: { inputTokens: 40, outputTokens: 10 } })
    expect(h.invoke).toHaveBeenCalledTimes(1)
  })

  it('records each prepared payload before invocation and closes the round with stable ids', async () => {
    const h = harness()
    await runLoop('说明当前状态', h.ports, { ...options, thinking: 'enabled' })
    const request = h.records.find((record) => record.type === 'model_request')
    const response = h.records.find((record) => record.type === 'model_response')

    expect(request?.snapshot).toMatchObject({ model: 'scripted', thinking: 'enabled' })
    expect(request?.requestId).toBeTruthy()
    expect(response?.requestId).toBe(request?.requestId)
    expect(h.order.indexOf('model_request')).toBeLessThan(h.order.indexOf('invoke'))
    expect(h.records.at(-1)).toMatchObject({ type: 'round_finished', stopReason: 'completed' })
    expect(new Set(h.records.map((record) => record.roundId)).size).toBe(1)
    expect(h.records.every((record) => record.formatVersion === 1)).toBe(true)
    expect(h.records.map((record) => record.seq)).toEqual(h.records.map((_, index) => index + 1))
  })

  it.each([0, -1, Number.POSITIVE_INFINITY])('rejects invalid step budget=%s before work', async (maxSteps) => {
    const h = harness()
    const result = await runLoop('说明当前状态', h.ports, {
      ...options, budget: { ...options.budget, maxSteps },
    })
    expect(result).toMatchObject({ stopReason: 'error', detail: 'invalid_budget' })
    expect(h.prepare).not.toHaveBeenCalled()
    expect(h.execute).not.toHaveBeenCalled()
  })

  it('rejects a missing required budget even when called outside TypeScript', async () => {
    const h = harness()
    const budget = { ...options.budget }
    delete (budget as Partial<typeof budget>).maxSteps
    expect(await runLoop('hello', h.ports, { ...options, budget })).toMatchObject({ stopReason: 'error', detail: 'invalid_budget' })
    expect(h.prepare).not.toHaveBeenCalled()
  })

  it('rejects a context policy dropping tool results before sending the next request', async () => {
    const h = harness([toolRequest(), answer()])
    h.assemble.mockImplementation(async input => [
      { role: 'system', content: input.systemPrompt },
      ...input.messages.filter(message => message.role !== 'tool'),
    ])
    expect(await runLoop('read', h.ports, options)).toMatchObject({ stopReason: 'error', detail: 'invalid_context' })
    expect(h.invoke).toHaveBeenCalledTimes(1)
  })

  it('enforces output bytes even if a tool port fails to limit multibyte text', async () => {
    const h = harness([toolRequest(), answer()])
    h.execute.mockResolvedValueOnce({ callId: 'read-1', status: 'success', output: '中文'.repeat(50) })
    expect((await runLoop('read', h.ports, { ...options, budget: { ...options.budget, maxToolOutputBytes: 24 } })).stopReason).toBe('completed')
    const observation = h.requests[1]?.messages.find(message => message.role === 'tool')
    expect(observation?.role).toBe('tool')
    if (observation?.role === 'tool') {
      expect(Buffer.byteLength(observation.result.output)).toBeLessThanOrEqual(24)
      expect(observation.result.output).not.toContain('\uFFFD')
    }
  })

  it('includes waiting for the request record in the per-model deadline', async () => {
    vi.useFakeTimers()
    const h = harness()
    h.append.mockImplementation(record => record.type === 'model_request' ? new Promise<void>(() => {}) : Promise.resolve())
    const pending = runLoop('hello', h.ports, { ...options, budget: { ...options.budget, modelTimeoutMs: 10 } })
      .then(value => ({ value }), (error: unknown) => ({ error }))
    await vi.advanceTimersByTimeAsync(11)
    expect(await pending).toMatchObject({ value: { stopReason: 'timeout', detail: 'model_timeout' } })
    expect(h.invoke).not.toHaveBeenCalled()
  })

  it('triggers tool-free graceful wrap-up on final step or near token budget when enabled', async () => {
    // 1. 最后一步（maxSteps=2, step=1）进入无工具优雅收尾
    const hSteps = harness([toolRequest(), answer('基于已读取内容完成收尾总结。')])
    const resSteps = await runLoop('读取并总结', hSteps.ports, {
      ...options,
      gracefulWrapUp: true,
      budget: { ...options.budget, maxSteps: 2 },
    })
    expect(resSteps).toMatchObject({ stopReason: 'completed', output: '基于已读取内容完成收尾总结。' })
    expect(hSteps.requests[0]?.tools).toHaveLength(1)
    expect(hSteps.requests[1]?.tools).toEqual([])
    // System Prompt（messages[0]）必须保持字节级稳定以保护 KV Prompt Cache；收尾提醒尾插在最后一条 user 消息
    expect(hSteps.requests[1]?.messages[0]).toEqual(hSteps.requests[0]?.messages[0])
    const wrapReminder = hSteps.requests[1]?.messages.at(-1)
    expect(wrapReminder?.role === 'user' ? wrapReminder.content : '').toContain('[运行收尾提醒]')

    // 2. Token 累计达到 85% 预警线提前进入无工具优雅收尾
    const hBudget = harness([
      { ...toolRequest(), usage: { inputTokens: 80, outputTokens: 10 } },
      { ...answer('预算逼近，已输出最终结论。'), usage: { inputTokens: 5, outputTokens: 4 } },
    ])
    const resBudget = await runLoop('紧预算探索', hBudget.ports, {
      ...options,
      gracefulWrapUp: true,
      budget: { ...options.budget, maxSteps: 6, maxTotalTokens: 100 },
    })
    expect(resBudget).toMatchObject({ stopReason: 'completed', output: '预算逼近，已输出最终结论。' })
    expect(hBudget.requests[1]?.tools).toEqual([])
  })

  it('partitions mixed read/write tool calls into concurrent read batches separated by serial write barriers and preserves original result order', async () => {
    const timeline: string[] = []
    let releaseRead1!: () => void
    let read2Started = false
    const read1Gate = new Promise<void>(r => { releaseRead1 = r })

    const calls = [
      { id: 'r1', name: 'read_file', arguments: { path: 'a.ts' } },
      { id: 'r2', name: 'read_file', arguments: { path: 'b.ts' } },
      { id: 'w1', name: 'write_file', arguments: { path: 'a.ts' } },
      { id: 'r3', name: 'read_file', arguments: { path: 'a.ts' } },
      { id: 'r4', name: 'read_file', arguments: { path: 'c.ts' } },
    ]
    const h = harness([toolRequest(calls), answer('全部完成')])
    h.ports.tools.isConcurrencySafe = (c) => c.name === 'read_file'
    h.execute.mockImplementation(async (c) => {
      timeline.push(`start:${c.id}`)
      if (c.id === 'r1') {
        await read1Gate
      } else if (c.id === 'r2') {
        read2Started = true
        // r2 已与 r1 真正并发启动，此时放行 r1 且 r2 先于 r1 完成
        releaseRead1()
      }
      timeline.push(`end:${c.id}`)
      return { callId: c.id, status: 'success', output: `ok:${c.id}` }
    })

    const res = await runLoop('读写混合批次', h.ports, options)
    expect(res.stopReason).toBe('completed')
    // 1. r1 与 r2 真正并发执行（r1 未结束前 r2 就已启动）
    expect(read2Started).toBe(true)
    expect(timeline.indexOf('start:r2')).toBeLessThan(timeline.indexOf('end:r1'))
    // 2. 写屏障 w1 必须等 r1/r2 全部结束才开始，且 r3/r4 必须等 w1 结束后才开始
    expect(timeline.indexOf('start:w1')).toBeGreaterThan(timeline.indexOf('end:r1'))
    expect(timeline.indexOf('start:w1')).toBeGreaterThan(timeline.indexOf('end:r2'))
    expect(timeline.indexOf('start:r3')).toBeGreaterThan(timeline.indexOf('end:w1'))
    expect(timeline.indexOf('start:r4')).toBeGreaterThan(timeline.indexOf('end:w1'))
    // 3. 回传给模型的 tool_result 严格保持原始 [r1, r2, w1, r3, r4] 顺序
    const toolOrder = h.requests[1]?.messages
      .filter((m): m is Extract<typeof m, { role: 'tool' }> => m.role === 'tool')
      .map(m => m.result.callId)
    expect(toolOrder).toEqual(['r1', 'r2', 'w1', 'r3', 'r4'])
  })

  it('aggregates cachedInputTokens and cacheCreationInputTokens across steps and summarizes hit rate accurately', async () => {
    const h = harness([
      {
        ...toolRequest(),
        usage: { inputTokens: 1_000, outputTokens: 100, cachedInputTokens: 400, cacheCreationInputTokens: 200 },
      },
      {
        ...answer('完成'),
        usage: { inputTokens: 1_500, outputTokens: 150, cachedInputTokens: 1_100 },
      },
    ])
    const res = await runLoop('测试缓存累计', h.ports, options)
    expect(res.stopReason).toBe('completed')
    expect(res.usage).toEqual({
      inputTokens: 2_500,
      outputTokens: 250,
      cachedInputTokens: 1_500,
      cacheCreationInputTokens: 200,
    })

    const combined = aggregateModelUsage([
      res.usage,
      { inputTokens: 500, outputTokens: 50, cachedInputTokens: 0 },
      undefined,
    ])
    const summary = summarizeTokenUsage(combined)
    expect(summary).toEqual({
      inputTokens: 3_000,
      outputTokens: 300,
      totalTokens: 3_300,
      cachedInputTokens: 1_500,
      uncachedInputTokens: 1_500,
      cacheCreationInputTokens: 200,
      cacheHitRate: 0.5,
    })
  })

  it('rejects leaked DSML/XML pseudo tool-call markup instead of returning completed', async () => {
    const leaked = '\n<｜DSML｜ calls>\n<｜DSML｜ invoke name="bash"><｜DSML｜ parameter name="command">ls</｜DSML｜ parameter></｜DSML｜ invoke>\n</｜DSML｜ calls>'
    const h = harness([toolRequest(), answer(leaked)])
    const res = await runLoop('执行任务', h.ports, {
      ...options,
      gracefulWrapUp: true,
      budget: { ...options.budget, maxSteps: 2 },
    })
    expect(res.stopReason).toBe('error')
    expect(res.detail).toBe('model_markup_leak')
    expect(res.output).toBe('')
  })

  it('triggers graceful wrap-up early enough to finish within maxTotalTokens without tripping budget_exceeded', async () => {
    // 每步输入约 12k：第 1 步用 12k（剩 28k < 12k*2.1+3k = 28.2k）-> 第 2 步提前收尾，最终总计 25k <= 40k 体面 completed
    const h = harness([
      { ...toolRequest(), usage: { inputTokens: 12_000, outputTokens: 200 } },
      { ...answer('提前一步优雅收尾，稳稳落在预算内。'), usage: { inputTokens: 12_000, outputTokens: 800 } },
    ])
    const res = await runLoop('长任务', h.ports, {
      ...options,
      gracefulWrapUp: true,
      budget: { ...options.budget, maxSteps: 10, maxTotalTokens: 40_000, maxOutputTokens: 4_096 },
    })
    expect(res.stopReason).toBe('completed')
    expect(res.output).toContain('提前一步优雅收尾')
    expect(h.requests[1]?.tools).toEqual([])
  })

  it('recovers once from finishReason=length when recoverOnTruncation is enabled by escalating maxOutputTokens and injecting split reminder', async () => {
    const truncated: ModelResponse = {
      message: { role: 'assistant', content: '半截截断正文', toolCalls: [] },
      finishReason: 'length',
      usage: { inputTokens: 1_000, outputTokens: 4_096 },
    }
    const h = harness([truncated, answer('已按分块策略完成写入。')])
    const res = await runLoop('写大文件', h.ports, {
      ...options,
      recoverOnTruncation: true,
      maxTruncationRecoveries: 1,
      budget: { ...options.budget, maxOutputTokens: 4_096, maxTotalTokens: 30_000 },
    })

    expect(res.stopReason).toBe('completed')
    expect(res.output).toBe('已按分块策略完成写入。')
    expect(h.requests).toHaveLength(2)
    expect(h.requests[1]?.maxOutputTokens).toBe(8_192)
    const reminder = h.requests[1]?.messages.at(-1)
    expect(reminder?.role === 'user' && reminder.content).toContain('[输出截断自愈提醒]')
    expect(h.records.some(r => r.type === 'hook_event' && r.phase === 'truncation_recovery')).toBe(true)

    // 若连续两次都截断（超出 maxTruncationRecoveries），仍须诚实失败为 model_truncated
    const h2 = harness([truncated, truncated])
    const res2 = await runLoop('持续截断', h2.ports, {
      ...options,
      recoverOnTruncation: true,
      maxTruncationRecoveries: 1,
      budget: { ...options.budget, maxOutputTokens: 4_096, maxTotalTokens: 30_000 },
    })
    expect(res2.stopReason).toBe('error')
    expect(res2.detail).toBe('model_truncated')
  })

  it('discounts cachedInputTokens by cacheTokenBudgetWeight for budget enforcement while reporting full nominal usage', async () => {
    // 每步名义 input=10,000（其中 9,000 命中缓存，weight=0.1 -> 等效输入仅 1,900）+ output=100 = 2,000 等效 tok
    // 2 步名义总计 20,200 > maxTotalTokens(10,000)，但等效总计仅 4,000 <= 10,000 -> 应正常 completed 且如实上报完整名义 usage
    const h = harness([
      { ...toolRequest(), usage: { inputTokens: 10_000, outputTokens: 100, cachedInputTokens: 9_000 } },
      { ...answer('缓存折算预算下顺利完成。'), usage: { inputTokens: 10_000, outputTokens: 100, cachedInputTokens: 9_000 } },
    ])
    const res = await runLoop('测试缓存折算预算', h.ports, {
      ...options,
      cacheTokenBudgetWeight: 0.1,
      budget: { ...options.budget, maxTotalTokens: 10_000 },
    })

    expect(res.stopReason).toBe('completed')
    expect(res.output).toBe('缓存折算预算下顺利完成。')
    expect(res.usage).toEqual({
      inputTokens: 20_000,
      outputTokens: 200,
      cachedInputTokens: 18_000,
    })
  })

  it('pauses toolTimeoutMs during runWithoutToolTimeout (e.g. human approval) while enforcing timeout on actual execution and immediate run cancellation', async () => {
    const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

    // 1. 审批等待 90ms（> toolTimeoutMs=45）+ 实际执行 10ms -> 应顺利成功，不误报 tool_timeout
    const h1 = harness([toolRequest([call('c-approve')]), answer('审批后执行成功')])
    h1.ports.tools.execute = vi.fn(async (toolCall, signal, _maxBytes, execOpts): Promise<ToolResult> => {
      expect(execOpts?.runWithoutToolTimeout).toBeTypeOf('function')
      await execOpts!.runWithoutToolTimeout!(async () => {
        await sleep(90)
      })
      signal.throwIfAborted()
      await sleep(10)
      signal.throwIfAborted()
      return { callId: toolCall.id, status: 'success', output: 'approved_and_ran' }
    })
    const res1 = await runLoop('需要审批的工具', h1.ports, {
      ...options,
      budget: { ...options.budget, toolTimeoutMs: 45 },
    })
    expect(res1.stopReason).toBe('completed')
    expect(res1.output).toBe('审批后执行成功')
    const toolRec1 = h1.records.find(r => r.type === 'tool_result')
    expect(toolRec1?.type === 'tool_result' && toolRec1.result.status).toBe('success')

    // 2. 审批结束后工具实际执行耗时 90ms（> toolTimeoutMs=40）-> 仍应正常触发 tool_timeout
    const h2 = harness([toolRequest([call('c-slow')]), answer('工具执行超时已处理')])
    h2.ports.tools.execute = vi.fn(async (toolCall, signal, _maxBytes, execOpts): Promise<ToolResult> => {
      await execOpts!.runWithoutToolTimeout!(async () => {
        await sleep(60)
      })
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, 120)
        signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')) }, { once: true })
      })
      return { callId: toolCall.id, status: 'success', output: 'should_not_finish' }
    })
    const res2 = await runLoop('审批后卡死的慢工具', h2.ports, {
      ...options,
      budget: { ...options.budget, toolTimeoutMs: 40 },
    })
    expect(res2.stopReason).toBe('completed')
    const toolRec2 = h2.records.find(r => r.type === 'tool_result')
    expect(toolRec2?.type === 'tool_result' && toolRec2.result).toEqual({
      callId: 'c-slow',
      status: 'unknown',
      output: 'tool_timeout',
    })

    // 3. 暂停期间用户主动取消（options.signal.abort()）-> 必须立即中止，绝不悬挂
    const ac = new AbortController()
    const h3 = harness([toolRequest([call('c-cancel')]), answer('never')])
    h3.ports.tools.execute = vi.fn(async (toolCall, _signal, _maxBytes, execOpts): Promise<ToolResult> => {
      await execOpts!.runWithoutToolTimeout!(async (runSignal: AbortSignal) => {
        setTimeout(() => ac.abort(), 20)
        await new Promise<void>((_resolve, reject) => {
          runSignal.addEventListener('abort', () => reject(new Error('user_cancelled')), { once: true })
        })
      })
      return { callId: toolCall.id, status: 'success', output: 'never' }
    })
    const res3 = await runLoop('审批期间取消', h3.ports, {
      ...options,
      signal: ac.signal,
      budget: { ...options.budget, toolTimeoutMs: 40 },
    })
    expect(res3.stopReason).toBe('cancelled')
  })
})
