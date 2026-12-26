/**
 * 显式线性执行循环：上下文 → 已记录的模型请求 → 工具 → 观察 → 结束。
 *
 * 边界：只依赖内核 IR/端口；预算、取消、工具配对不可由普通插件关闭。
 * 不含任务规划、模型路由、反思、重试或循环模式识别。
 */

import type { LoopOptions, LoopPorts, LoopResult, LoopTraceRecord, Message, ToolCall, ToolResult } from './loop-types.js'
import { abortFault, assertPairedHistory, deadline, interruptible, limitText, LoopFault } from './limits.js'

const DEFAULT_MAX_TOOL_CONCURRENCY = 6

/**
 * 将单步工具调用列表按原序切分为连续执行批次：
 * - 连续满足 `isConcurrencySafe === true` 的只读调用合并为并发批（不跨写屏障重排，严格保住读写因果依赖）；
 * - 任何非并发安全调用（写/执行/需审批/未知参数）独占单元素串行屏障批。
 */
function partitionToolBatches(
  calls: readonly ToolCall[],
  isSafe: (call: ToolCall) => boolean,
): Array<{ readonly concurrent: boolean; readonly calls: ToolCall[] }> {
  const batches: Array<{ readonly concurrent: boolean; readonly calls: ToolCall[] }> = []
  for (const call of calls) {
    let safe = false
    try {
      safe = Boolean(isSafe(call))
    } catch {
      safe = false
    }
    const prev = batches.at(-1)
    if (safe && prev && prev.concurrent) {
      prev.calls.push(call)
    } else {
      batches.push({ concurrent: safe, calls: [call] })
    }
  }
  return batches
}

/** 执行一次有界运行；completed 只代表交互结束，不代表答案通过外部验收。 */
export async function runLoop(
  input: string,
  ports: LoopPorts,
  options: LoopOptions,
): Promise<LoopResult> {
  const start = performance.now()
  const roundId = crypto.randomUUID()
  let seq = 0
  let output = ''
  let usageKnown = true
  const usage = { inputTokens: 0, outputTokens: 0 }
  let lastStepInputTokens = 0
  const result = (stopReason: LoopResult['stopReason'], detail?: string): LoopResult => ({
    roundId, output, stopReason, detail, durationMs: Math.max(0, Math.round(performance.now() - start)),
    ...(usageKnown && seq > 0 ? { usage: { ...usage } } : {}),
  })
  if (options.signal?.aborted) return result('cancelled', 'cancelled')
  const budgetKeys = ['maxSteps', 'maxDurationMs', 'modelTimeoutMs', 'toolTimeoutMs', 'maxOutputTokens', 'maxTotalTokens', 'maxToolOutputBytes'] as const
  if (budgetKeys.some(key => !Number.isSafeInteger(options.budget[key]) || options.budget[key] <= 0)) {
    return result('error', 'invalid_budget')
  }

  const run = deadline(options.signal, options.budget.maxDurationMs, 'run_timeout')
  type Payload = LoopTraceRecord extends infer R ? R extends LoopTraceRecord ? Omit<R, 'formatVersion' | 'roundId' | 'seq' | 'at'> : never : never
  let traceFailed = false
  let requestId = ''
  let pending: ToolCall[] = []
  const activeCalls = new Set<ToolCall>()
  const seenCalls = new Set<string>()
  const messages: Message[] = [
    ...(options.initialMessages ? structuredClone([...options.initialMessages]) : []),
    { role: 'user', content: input },
  ]
  let closing: ReturnType<typeof deadline> | undefined

  async function emit(payload: Payload, terminal = false, signal = run.signal): Promise<void> {
    if (traceFailed) throw new LoopFault('error', 'trace_failed')
    // Why: 取消后仍须结算在途调用；使用独立且有限的收尾窗口，不能被已取消信号直接吞掉。
    if (terminal) closing ??= deadline(undefined, 1_000, 'trace_cleanup_timeout')
    const target = terminal ? closing!.signal : signal
    try {
      const record = { ...payload, formatVersion: 1, roundId, seq: ++seq, at: new Date().toISOString() } as LoopTraceRecord
      await interruptible(() => ports.trace.append(record), target)
    } catch (error) {
      if (!terminal && target.aborted) throw abortFault(target)
      traceFailed = true
      throw new LoopFault('error', 'trace_failed')
    }
  }

  let ending: LoopFault | undefined
  try {
    await emit({ type: 'round_started', input, modelId: ports.model.modelId, budget: { ...options.budget }, ...(options.thinking ? { thinking: options.thinking } : {}) })
    if (options.thinking && !ports.model.thinkingModes.includes(options.thinking)) {
      throw new LoopFault('error', 'unsupported_thinking')
    }
    for (let step = 0; step < options.budget.maxSteps; step++) {
      const wrapUpRatio = options.wrapUpTokenRatio ?? 0.85
      const totalTokensSoFar = usage.inputTokens + usage.outputTokens
      const remainingTokens = options.budget.maxTotalTokens - totalTokensSoFar
      const estimatedWrapUpNeed =
        lastStepInputTokens > 0
          ? Math.ceil(lastStepInputTokens * 1.25) + Math.min(options.budget.maxOutputTokens, 2_048)
          : 0
      const isWrapUpStep =
        Boolean(options.gracefulWrapUp) &&
        step > 0 &&
        (step === options.budget.maxSteps - 1 ||
          (usageKnown &&
            (totalTokensSoFar >= Math.floor(options.budget.maxTotalTokens * wrapUpRatio) ||
              (estimatedWrapUpNeed > 0 && remainingTokens <= estimatedWrapUpNeed))))
      const stepSystemPrompt = isWrapUpStep
        ? `${options.systemPrompt}\n\n[运行收尾提醒] 当前步数或 Token 预算即将达到上限，本轮不再开放工具调用。请立即基于已收集到的真实证据给出简洁、准确的最终回答，并如实说明尚未核实的部分（若有）。`
        : options.systemPrompt
      let context: readonly Message[]
      try { context = await interruptible(() => ports.context.assemble({ systemPrompt: stepSystemPrompt, messages: structuredClone(messages) }, run.signal), run.signal) }
      catch (error) { throw error instanceof LoopFault ? error : new LoopFault('error', 'context_failed') }
      assertPairedHistory(context)
      requestId = `${roundId}/request-${step + 1}`
      const modelStart = performance.now()
      const model = deadline(run.signal, options.budget.modelTimeoutMs, 'model_timeout')
      let response
      let invoked = false
      try {
        const prepared = await interruptible(() => ports.model.prepare({
          messages: context, tools: isWrapUpStep ? [] : ports.tools.definitions,
          ...(options.thinking ? { thinking: options.thinking } : {}),
          maxOutputTokens: options.budget.maxOutputTokens,
        }, model.signal), model.signal)
        await emit({ type: 'model_request', requestId, snapshot: prepared.snapshot }, false, model.signal)
        const handleDelta = options.onTextDelta
          ? (delta: { readonly type: 'text'; readonly text: string }) => {
              if (delta.type === 'text' && delta.text) options.onTextDelta?.(delta.text)
            }
          : undefined
        response = await interruptible(() => { invoked = true; return prepared.invoke(model.signal, handleDelta) }, model.signal)
      } catch (error) {
        // Why: 请求已发出却未收到可用响应，服务端可能已经计费，不能将未知用量记成零。
        if (invoked) usageKnown = false
        throw error instanceof LoopFault ? error : new LoopFault('error', 'model_failed')
      }
      finally { model.dispose() }
      const measured = response.usage
      if (measured && Number.isSafeInteger(measured.inputTokens) && measured.inputTokens >= 0 && Number.isSafeInteger(measured.outputTokens) && measured.outputTokens >= 0) {
        usage.inputTokens += measured.inputTokens
        usage.outputTokens += measured.outputTokens
        lastStepInputTokens = measured.inputTokens
      } else usageKnown = false
      await emit({ type: 'model_response', requestId, response, durationMs: Math.round(performance.now() - modelStart) })
      if (typeof response.message?.content !== 'string' || !Array.isArray(response.message.toolCalls)) {
        throw new LoopFault('error', 'invalid_model_response')
      }
      output = response.message.content
      const calls = response.message.toolCalls
      if (calls.length) {
        if (calls.length > 32 || calls.some(call => !call || typeof call.id !== 'string' || !call.id || typeof call.name !== 'string' || !call.name || seenCalls.has(call.id)) || new Set(calls.map(call => call.id)).size !== calls.length) {
          throw new LoopFault('error', 'invalid_tool_calls')
        }
        for (const call of calls) seenCalls.add(call.id)
        pending = [...calls]
      }
      if (response.finishReason === 'length') throw new LoopFault('error', 'model_truncated')
      if (response.finishReason === 'refusal') throw new LoopFault('error', 'model_refused')
      if (!['stop', 'tool_calls'].includes(response.finishReason) || (response.finishReason === 'stop') === Boolean(calls.length)) {
        throw new LoopFault('error', 'invalid_model_response')
      }
      if (usage.inputTokens + usage.outputTokens > options.budget.maxTotalTokens) throw new LoopFault('budget_exceeded', 'token_budget')
      if (!calls.length) {
        if (!output.trim()) throw new LoopFault('error', 'invalid_model_response')
        break
      }
      messages.push(response.message)
      if (step + 1 >= options.budget.maxSteps) throw new LoopFault('max_steps', 'max_steps')
      if (!usageKnown) throw new LoopFault('error', 'usage_unavailable')
      if (usage.inputTokens + usage.outputTokens >= options.budget.maxTotalTokens) throw new LoopFault('budget_exceeded', 'token_budget')

      const maxConcurrency = Math.max(1, options.maxToolConcurrency ?? DEFAULT_MAX_TOOL_CONCURRENCY)
      const isSafe = (call: ToolCall) => (ports.tools.isConcurrencySafe ? ports.tools.isConcurrencySafe(call) : false)
      const batches = partitionToolBatches(calls, isSafe)

      const executeOneCall = async (call: ToolCall): Promise<{ readonly call: ToolCall; readonly result: ToolResult; readonly durationMs: number }> => {
        const toolStart = performance.now()
        activeCalls.add(call)
        const tool = deadline(run.signal, options.budget.toolTimeoutMs, 'tool_timeout')
        let toolResult: ToolResult
        try {
          toolResult = await interruptible(() => ports.tools.execute(call, tool.signal, options.budget.maxToolOutputBytes), tool.signal)
        } catch (error) {
          if (run.signal.aborted) throw abortFault(run.signal)
          toolResult = { callId: call.id, status: error instanceof LoopFault ? 'unknown' : 'error', output: error instanceof Error ? error.message : 'tool_failed' }
        } finally {
          tool.dispose()
        }
        if (!toolResult || toolResult.callId !== call.id) throw new LoopFault('error', 'tool_result_mismatch')
        if (typeof toolResult.output !== 'string' || !['success', 'error', 'cancelled', 'not_executed', 'unknown'].includes(toolResult.status)) {
          throw new LoopFault('error', 'invalid_tool_result')
        }
        const limited = limitText(toolResult.output, options.budget.maxToolOutputBytes)
        toolResult = { ...toolResult, ...(limited !== toolResult.output ? { rawOutput: toolResult.output } : {}), output: limited }
        return { call, result: toolResult, durationMs: Math.round(performance.now() - toolStart) }
      }

      for (const batch of batches) {
        if (!batch.concurrent || batch.calls.length === 1) {
          for (const call of batch.calls) {
            const done = await executeOneCall(call)
            activeCalls.delete(call)
            pending.shift()
            await emit({ type: 'tool_result', requestId, result: done.result, durationMs: done.durationMs })
            messages.push({ role: 'tool', result: done.result })
          }
          continue
        }

        // 连续只读并发批：按 maxConcurrency 分窗并发执行，严格按原序落盘与回传模型
        for (let offset = 0; offset < batch.calls.length; offset += maxConcurrency) {
          const chunk = batch.calls.slice(offset, offset + maxConcurrency)
          const settled = await Promise.all(chunk.map(call => executeOneCall(call)))
          for (const done of settled) {
            activeCalls.delete(done.call)
            pending.shift()
            await emit({ type: 'tool_result', requestId, result: done.result, durationMs: done.durationMs })
            messages.push({ role: 'tool', result: done.result })
          }
        }
      }
      output = ''
    }
  } catch (error) { ending = error instanceof LoopFault ? error : new LoopFault('error', 'internal_error') }
  finally { run.dispose() }

  if (!traceFailed) {
    try {
      for (const call of pending) {
        await emit({ type: 'tool_result', requestId, result: {
          callId: call.id, status: activeCalls.has(call) ? 'unknown' : 'not_executed', output: ending?.detail ?? 'run_stopped',
        } }, true)
      }
      await emit({ type: 'round_finished', stopReason: ending?.stopReason ?? 'completed', durationMs: Math.round(performance.now() - start), ...(ending ? { detail: ending.detail } : {}) }, true)
    } catch { ending = new LoopFault('error', 'trace_failed') }
  }
  closing?.dispose()
  return result(ending?.stopReason ?? 'completed', ending?.detail)
}
