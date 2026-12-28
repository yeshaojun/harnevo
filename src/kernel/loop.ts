/**
 * 显式线性执行循环：上下文 → 已记录的模型请求 → 工具 → 观察 → 结束。
 *
 * 边界：只依赖内核 IR/端口；预算、取消、工具配对不可由普通插件关闭。
 * 支持受控 LoopHooks 与可选的上下文超长响应式压缩（默认关闭，保护基线契约）。
 */

import {
  ModelError,
  type LoopOptions,
  type LoopPorts,
  type LoopResult,
  type LoopTraceRecord,
  type Message,
  type ModelResponse,
  type ToolCall,
  type ToolResult,
} from './loop-types.js'
import { abortFault, assertPairedHistory, deadline, interruptible, limitText, LoopFault, pausableDeadline } from './limits.js'

const DEFAULT_MAX_TOOL_CONCURRENCY = 6

/**
 * 检测模型在无工具或收尾阶段泄漏到正文的内部伪工具调用协议标记（如 DeepSeek `<｜DSML｜` 或 XML `<function_calls>`）。
 * Why: 实测轨迹 #87b72cd4 显示无工具收尾时模型可能将伪工具调用泄到 content，绝不能将其当作正常 completed 回答返回用户。
 */
const LEAKED_TOOL_MARKUP_PATTERN =
  /(?:<[｜|]DSML[｜|]|<\/?[｜|]DSML[｜|]|<function_calls>\s*<invoke\b|<tool_call>\s*\{)/i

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
  let cachedInputTokensTotal = 0
  let hasCachedTokens = false
  let cacheCreationInputTokensTotal = 0
  let hasCacheCreationTokens = false
  let lastStepEffectiveInputTokens = 0
  const cacheBudgetWeight =
    typeof options.cacheTokenBudgetWeight === 'number' &&
    Number.isFinite(options.cacheTokenBudgetWeight)
      ? Math.min(1, Math.max(0, options.cacheTokenBudgetWeight))
      : 1
  const computeEffectiveBudgetTokens = (): number => {
    const cached = hasCachedTokens ? Math.min(usage.inputTokens, cachedInputTokensTotal) : 0
    const uncached = Math.max(0, usage.inputTokens - cached)
    return Math.round(uncached + cached * cacheBudgetWeight) + usage.outputTokens
  }
  const result = (stopReason: LoopResult['stopReason'], detail?: string): LoopResult => ({
    roundId, output, stopReason, detail, durationMs: Math.max(0, Math.round(performance.now() - start)),
    ...(usageKnown && seq > 0
      ? {
          usage: {
            ...usage,
            ...(hasCachedTokens ? { cachedInputTokens: cachedInputTokensTotal } : {}),
            ...(hasCacheCreationTokens ? { cacheCreationInputTokens: cacheCreationInputTokensTotal } : {}),
          },
        }
      : {}),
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
  const hooks = options.hooks ?? []
  const pendingReminders: string[] = []
  let forcedWrapUp: { readonly reminder: string; readonly reason: string } | undefined
  let reactiveCompactionCount = 0
  const maxReactiveCompactions = Math.max(0, Math.floor(options.maxReactiveCompactions ?? 1))
  let truncationRecoveryCount = 0
  const maxTruncationRecoveries = Math.max(0, Math.floor(options.maxTruncationRecoveries ?? 1))
  let escalatedOutputTokens: number | undefined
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
      const stepReminders = pendingReminders.splice(0, pendingReminders.length)

      // 1. 执行受控 beforeModel Hooks（异常隔离，不能绕过预算或取消底线）
      for (const hook of hooks) {
        if (!hook.beforeModel) continue
        try {
          const decision = await interruptible(
            () => Promise.resolve(hook.beforeModel!({ roundId, step, maxSteps: options.budget.maxSteps, messages })),
            run.signal,
          )
          if (!decision || decision.action === 'continue') continue
          if (decision.action === 'inject_reminder') {
            if (decision.reminder.trim()) stepReminders.push(decision.reminder.trim())
            await emit({
              type: 'hook_event',
              hook: hook.name,
              phase: 'before_model',
              action: 'inject_reminder',
              ...(decision.reason ? { detail: decision.reason } : {}),
            })
          } else if (decision.action === 'force_wrap_up') {
            forcedWrapUp = { reminder: decision.reminder, reason: decision.reason }
            await emit({
              type: 'hook_event',
              hook: hook.name,
              phase: 'before_model',
              action: 'force_wrap_up',
              detail: decision.reason,
            })
          } else if (decision.action === 'abort') {
            await emit({
              type: 'hook_event',
              hook: hook.name,
              phase: 'before_model',
              action: 'abort',
              detail: decision.detail,
            })
            throw new LoopFault(decision.stopReason ?? 'error', decision.detail)
          }
        } catch (error) {
          if (error instanceof LoopFault) throw error
          if (run.signal.aborted) throw abortFault(run.signal)
          await emit({
            type: 'hook_event',
            hook: hook.name,
            phase: 'before_model',
            action: 'hook_error',
            detail: error instanceof Error ? error.message : 'hook_failed',
          })
        }
      }

      const wrapUpRatio = options.wrapUpTokenRatio ?? 0.85
      const effectiveTokensSoFar = computeEffectiveBudgetTokens()
      const remainingTokens = options.budget.maxTotalTokens - effectiveTokensSoFar
      // Why: 若本步仍开放工具，至少要承担「本步调用 + 下一步无工具收尾」两步等效开销；
      // 提前按 2.1x lastStepEffectiveInputTokens + 收尾输出预留判定，确保收尾步本身落在 maxTotalTokens 红线内体面 completed。
      const estimatedWrapUpNeed =
        lastStepEffectiveInputTokens > 0
          ? Math.ceil(lastStepEffectiveInputTokens * 2.1) + Math.min(options.budget.maxOutputTokens, 3_072)
          : 0
      const isBudgetWrapUpStep =
        Boolean(options.gracefulWrapUp) &&
        step > 0 &&
        (step === options.budget.maxSteps - 1 ||
          (usageKnown &&
            (effectiveTokensSoFar >= Math.floor(options.budget.maxTotalTokens * wrapUpRatio) ||
              (estimatedWrapUpNeed > 0 && remainingTokens <= estimatedWrapUpNeed))))
      const activeForcedWrapUp = forcedWrapUp
      const isWrapUpStep = Boolean(activeForcedWrapUp) || isBudgetWrapUpStep

      // Why: System Prompt（messages[0]）整轮必须保持字节级稳定以保护供应商 KV Prompt Cache；
      // 动态提醒（Hook 纠偏、优雅收尾）改为临时尾插 <system-reminder> 消息，既不击穿前缀缓存又贴近模型注意力末尾。
      const dynamicReminders: string[] = [...stepReminders]
      if (activeForcedWrapUp) {
        dynamicReminders.push(activeForcedWrapUp.reminder)
      } else if (isBudgetWrapUpStep) {
        dynamicReminders.push(
          '[运行收尾提醒] 当前步数或 Token 预算即将达到上限，本轮不再开放工具调用。请立即基于已收集到的真实证据，直接用自然语言给出简洁、准确的最终回答，并如实说明尚未核实的部分（若有）。严禁输出任何工具调用标签、函数调用代码或 <｜DSML｜ / XML 伪调用块。',
        )
      }
      const stepMessages: Message[] = structuredClone(messages)
      if (dynamicReminders.length > 0) {
        stepMessages.push({
          role: 'user',
          content: `<system-reminder>\n${dynamicReminders.join('\n\n')}\n</system-reminder>`,
        })
      }

      // 2. 上下文组装 + 模型调用（支持遇 context_length 触发至多 1 次响应式强制压缩重试）
      let response!: ModelResponse
      let modelStart = performance.now()
      let stepReactiveRetried = false
      let forceCompact = false

      while (true) {
        let context: readonly Message[]
        try {
          context = await interruptible(
            () =>
              ports.context.assemble(
                {
                  systemPrompt: options.systemPrompt,
                  messages: structuredClone(stepMessages),
                  ...(forceCompact ? { forceCompact: true } : {}),
                },
                run.signal,
              ),
            run.signal,
          )
        } catch (error) {
          throw error instanceof LoopFault ? error : new LoopFault('error', 'context_failed')
        }
        assertPairedHistory(context)
        requestId = stepReactiveRetried
          ? `${roundId}/request-${step + 1}-compact`
          : `${roundId}/request-${step + 1}`
        modelStart = performance.now()
        const model = deadline(run.signal, options.budget.modelTimeoutMs, 'model_timeout')
        let invoked = false
        try {
          const prepared = await interruptible(
            () =>
              ports.model.prepare(
                {
                  messages: context,
                  tools: isWrapUpStep ? [] : ports.tools.definitions,
                  ...(options.thinking ? { thinking: options.thinking } : {}),
                  maxOutputTokens: escalatedOutputTokens ?? options.budget.maxOutputTokens,
                },
                model.signal,
              ),
            model.signal,
          )
          await emit({ type: 'model_request', requestId, snapshot: prepared.snapshot }, false, model.signal)
          const handleDelta = options.onTextDelta
            ? (delta: { readonly type: 'text'; readonly text: string }) => {
                if (delta.type === 'text' && delta.text) options.onTextDelta?.(delta.text)
              }
            : undefined
          response = await interruptible(() => {
            invoked = true
            return prepared.invoke(model.signal, handleDelta)
          }, model.signal)
          break
        } catch (error) {
          const isContextLengthErr = error instanceof ModelError && error.kind === 'context_length'
          if (
            isContextLengthErr &&
            options.reactiveCompaction &&
            !stepReactiveRetried &&
            reactiveCompactionCount < maxReactiveCompactions &&
            !run.signal.aborted
          ) {
            // Why: 400/413 上下文超长被网关拒绝前尚未生成计费输出，允许按配置触发 1 次强制压缩自救。
            stepReactiveRetried = true
            reactiveCompactionCount += 1
            forceCompact = true
            await emit({
              type: 'hook_event',
              hook: 'reactive_compaction',
              phase: 'reactive_compaction',
              action: 'retry_after_compact',
              detail: error.message,
            })
            continue
          }
          // Why: 请求已发出却未收到可用响应，服务端可能已经计费，不能将未知用量记成零。
          if (invoked) usageKnown = false
          if (error instanceof LoopFault) throw error
          if (isContextLengthErr) throw new LoopFault('error', 'context_length_exceeded')
          throw new LoopFault('error', 'model_failed')
        } finally {
          model.dispose()
        }
      }

      const measured = response.usage
      if (measured && Number.isSafeInteger(measured.inputTokens) && measured.inputTokens >= 0 && Number.isSafeInteger(measured.outputTokens) && measured.outputTokens >= 0) {
        usage.inputTokens += measured.inputTokens
        usage.outputTokens += measured.outputTokens
        let stepCached = 0
        if (
          typeof measured.cachedInputTokens === 'number' &&
          Number.isSafeInteger(measured.cachedInputTokens) &&
          measured.cachedInputTokens >= 0 &&
          measured.cachedInputTokens <= measured.inputTokens
        ) {
          stepCached = measured.cachedInputTokens
          cachedInputTokensTotal += measured.cachedInputTokens
          hasCachedTokens = true
        }
        lastStepEffectiveInputTokens = Math.round(
          Math.max(0, measured.inputTokens - stepCached) + stepCached * cacheBudgetWeight,
        )
        if (
          typeof measured.cacheCreationInputTokens === 'number' &&
          Number.isSafeInteger(measured.cacheCreationInputTokens) &&
          measured.cacheCreationInputTokens >= 0
        ) {
          cacheCreationInputTokensTotal += measured.cacheCreationInputTokens
          hasCacheCreationTokens = true
        }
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
      if (response.finishReason === 'length') {
        const canRecoverTruncation =
          Boolean(options.recoverOnTruncation) &&
          truncationRecoveryCount < maxTruncationRecoveries &&
          !activeForcedWrapUp &&
          step + 1 < options.budget.maxSteps &&
          usageKnown &&
          computeEffectiveBudgetTokens() < options.budget.maxTotalTokens
        if (canRecoverTruncation) {
          truncationRecoveryCount += 1
          pending = []
          output = ''
          escalatedOutputTokens = Math.min(16_384, Math.max(options.budget.maxOutputTokens, options.budget.maxOutputTokens * 2))
          pendingReminders.push(
            '[输出截断自愈提醒] 你上一步的响应因达到单次输出 Token 上限（finish_reason=length）被截断，相关工具调用未生效。请缩短单次输出体量：一次只写 1 个文件；超过 150 行的大文件请先用 write_file 写前半段，再用 write_file(..., append=true) 分块追加后半段。',
          )
          await emit({
            type: 'hook_event',
            hook: 'truncation_recovery',
            phase: 'truncation_recovery',
            action: 'retry_after_truncation',
            detail: `escalatedMaxOutputTokens=${escalatedOutputTokens}`,
          })
          continue
        }
        throw new LoopFault('error', 'model_truncated')
      }
      if (response.finishReason === 'refusal') throw new LoopFault('error', 'model_refused')
      if (!['stop', 'tool_calls'].includes(response.finishReason) || (response.finishReason === 'stop') === Boolean(calls.length)) {
        throw new LoopFault('error', 'invalid_model_response')
      }
      if (computeEffectiveBudgetTokens() > options.budget.maxTotalTokens) throw new LoopFault('budget_exceeded', 'token_budget')
      if (!calls.length) {
        if (!output.trim()) throw new LoopFault('error', 'invalid_model_response')
        if (LEAKED_TOOL_MARKUP_PATTERN.test(output)) {
          // Why: 严禁将泄漏的 <｜DSML｜ / XML 伪工具调用当作正常回答呈现给用户或进入多轮上下文。
          output = ''
          if (activeForcedWrapUp) throw new LoopFault('error', activeForcedWrapUp.reason)
          throw new LoopFault('error', 'model_markup_leak')
        }
        if (activeForcedWrapUp) {
          // Why: 保留模型基于现有证据生成的收尾总结，同时诚实标记非正常完成（如 doom_loop_detected）。
          throw new LoopFault('error', activeForcedWrapUp.reason)
        }
        break
      }
      messages.push(response.message)
      if (step + 1 >= options.budget.maxSteps) throw new LoopFault('max_steps', 'max_steps')
      if (!usageKnown) throw new LoopFault('error', 'usage_unavailable')
      if (computeEffectiveBudgetTokens() >= options.budget.maxTotalTokens) throw new LoopFault('budget_exceeded', 'token_budget')

      const maxConcurrency = Math.max(1, options.maxToolConcurrency ?? DEFAULT_MAX_TOOL_CONCURRENCY)
      const isSafe = (call: ToolCall) => (ports.tools.isConcurrencySafe ? ports.tools.isConcurrencySafe(call) : false)
      const batches = partitionToolBatches(calls, isSafe)

      const runBeforeToolHooks = async (
        call: ToolCall,
      ): Promise<{ readonly blocked: false } | { readonly blocked: true; readonly output: string; readonly hookName: string; readonly reason: string }> => {
        for (const hook of hooks) {
          if (!hook.beforeTool) continue
          try {
            const decision = await interruptible(
              () => Promise.resolve(hook.beforeTool!({ roundId, step, call })),
              run.signal,
            )
            if (decision && decision.action === 'block') {
              return { blocked: true, output: decision.output, hookName: hook.name, reason: decision.reason }
            }
          } catch (error) {
            if (error instanceof LoopFault) throw error
            if (run.signal.aborted) throw abortFault(run.signal)
            await emit({
              type: 'hook_event',
              hook: hook.name,
              phase: 'before_tool',
              action: 'hook_error',
              detail: error instanceof Error ? error.message : 'hook_failed',
            })
          }
        }
        return { blocked: false }
      }

      const runAfterToolHooks = async (
        done: { readonly call: ToolCall; readonly result: ToolResult; readonly durationMs: number },
      ): Promise<void> => {
        for (const hook of hooks) {
          if (!hook.afterTool) continue
          try {
            const decision = await interruptible(
              () =>
                Promise.resolve(
                  hook.afterTool!({
                    roundId,
                    step,
                    call: done.call,
                    result: done.result,
                    durationMs: done.durationMs,
                  }),
                ),
              run.signal,
            )
            if (!decision || decision.action === 'continue') continue
            if (decision.action === 'inject_reminder') {
              if (decision.reminder.trim()) pendingReminders.push(decision.reminder.trim())
              await emit({
                type: 'hook_event',
                hook: hook.name,
                phase: 'after_tool',
                action: 'inject_reminder',
                ...(decision.reason ? { detail: decision.reason } : {}),
              })
            } else if (decision.action === 'force_wrap_up') {
              forcedWrapUp = { reminder: decision.reminder, reason: decision.reason }
              await emit({
                type: 'hook_event',
                hook: hook.name,
                phase: 'after_tool',
                action: 'force_wrap_up',
                detail: decision.reason,
              })
            } else if (decision.action === 'abort') {
              await emit({
                type: 'hook_event',
                hook: hook.name,
                phase: 'after_tool',
                action: 'abort',
                detail: decision.detail,
              })
              throw new LoopFault(decision.stopReason ?? 'error', decision.detail)
            }
          } catch (error) {
            if (error instanceof LoopFault) throw error
            if (run.signal.aborted) throw abortFault(run.signal)
            await emit({
              type: 'hook_event',
              hook: hook.name,
              phase: 'after_tool',
              action: 'hook_error',
              detail: error instanceof Error ? error.message : 'hook_failed',
            })
          }
        }
      }

      const executeOneCall = async (call: ToolCall): Promise<{ readonly call: ToolCall; readonly result: ToolResult; readonly durationMs: number }> => {
        const preCheck = await runBeforeToolHooks(call)
        if (preCheck.blocked) {
          await emit({
            type: 'hook_event',
            hook: preCheck.hookName,
            phase: 'before_tool',
            action: 'block',
            detail: preCheck.reason,
          })
          return {
            call,
            result: {
              callId: call.id,
              status: 'error',
              output: limitText(preCheck.output, options.budget.maxToolOutputBytes),
            },
            durationMs: 0,
          }
        }

        const toolStart = performance.now()
        activeCalls.add(call)
        const tool = pausableDeadline(run.signal, options.budget.toolTimeoutMs, 'tool_timeout')
        // Why: 人工审批等交互等待属于外部人机协作而非工具执行卡死；允许暂停单工具计时但保持 run.signal 即时可取消。
        const runWithoutToolTimeout = async <T>(work: (runSignal: AbortSignal) => Promise<T>): Promise<T> => {
          tool.pause()
          try {
            return await interruptible(() => work(run.signal), run.signal)
          } finally {
            tool.resume()
          }
        }
        let toolResult: ToolResult
        try {
          toolResult = await interruptible(
            () => ports.tools.execute(call, tool.signal, options.budget.maxToolOutputBytes, { runWithoutToolTimeout }),
            tool.signal,
          )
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
            await runAfterToolHooks(done)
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
            await runAfterToolHooks(done)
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
