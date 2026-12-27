/**
 * `doom-loop` 与内核 `LoopHooks` / `reactiveCompaction` 集成行为契约测试：
 * 验证 Nudge → Block → WrapUp & Stop 三阶梯、A-B 乒乓检测、合法翻页豁免、写操作进度重置、
 * Hook 异常隔离，以及遇 context_length 错误触发 1 次响应式压缩自救。
 */

import { describe, expect, it, vi } from 'vitest'
import {
  ModelError,
  runLoop,
  type ContextInput,
  type LoopHooks,
  type LoopOptions,
  type LoopPorts,
  type LoopTraceRecord,
  type Message,
  type ModelRequest,
  type ModelResponse,
  type ToolCall,
  type ToolResult,
} from '../../kernel/index.js'
import { canonicalizeValue, computeCallKey, createDoomLoopHook, type DoomLoopDetectionEvent } from './index.js'

const baseBudget = {
  maxSteps: 12,
  maxDurationMs: 60_000,
  modelTimeoutMs: 10_000,
  toolTimeoutMs: 5_000,
  maxOutputTokens: 1_024,
  maxTotalTokens: 50_000,
  maxToolOutputBytes: 16_384,
}

function makeToolResp(call: ToolCall): ModelResponse {
  return {
    message: { role: 'assistant', content: '', toolCalls: [call] },
    finishReason: 'tool_calls',
    usage: { inputTokens: 100, outputTokens: 20 },
  }
}

function makeStopResp(content: string): ModelResponse {
  return {
    message: { role: 'assistant', content, toolCalls: [] },
    finishReason: 'stop',
    usage: { inputTokens: 100, outputTokens: 30 },
  }
}

describe('plugins/doom-loop & kernel LoopHooks · resilience contracts', () => {
  it('canonicalizes object keys deterministically regardless of key order', () => {
    expect(canonicalizeValue({ b: 2, a: { d: 4, c: 3 } })).toBe('{"a":{"c":3,"d":4},"b":2}')
    const k1 = computeCallKey({ name: 'read_file', arguments: { path: 'a.ts', offset: 1 } })
    const k2 = computeCallKey({ name: 'read_file', arguments: { offset: 1, path: 'a.ts' } })
    const k3 = computeCallKey({ name: 'read_file', arguments: { path: 'a.ts', offset: 51 } })
    expect(k1).toBe(k2)
    expect(k1).not.toBe(k3)
  })

  it('escalates repeat_error through Nudge -> Block -> Force Wrap-Up & Stop preserving final summary', async () => {
    const detections: DoomLoopDetectionEvent[] = []
    const requests: ModelRequest[] = []
    const records: LoopTraceRecord[] = []
    let executedCount = 0

    // 3 次报错触发 Nudge -> 第 4 次被 Block -> 第 5 次再次被 Block 升级为 Force Wrap-Up -> 第 6 步无工具收尾总结
    const scripted: ModelResponse[] = [
      makeToolResp({ id: 'c1', name: 'bash', arguments: { command: 'pnpm broken' } }),
      makeToolResp({ id: 'c2', name: 'bash', arguments: { command: 'pnpm broken' } }),
      makeToolResp({ id: 'c3', name: 'bash', arguments: { command: 'pnpm broken' } }),
      makeToolResp({ id: 'c4', name: 'bash', arguments: { command: 'pnpm broken' } }),
      makeToolResp({ id: 'c5', name: 'bash', arguments: { command: 'pnpm broken' } }),
      makeStopResp('当前命令持续报错，已基于前序输出定位到缺失依赖，建议人工安装后重试。'),
    ]

    const ports: LoopPorts = {
      context: {
        assemble: async (input) => [{ role: 'system', content: input.systemPrompt }, ...input.messages],
      },
      model: {
        modelId: 'scripted',
        thinkingModes: ['disabled'],
        prepare: async (req) => {
          requests.push(structuredClone(req))
          return {
            snapshot: { step: requests.length },
            invoke: async () => scripted.shift()!,
          }
        },
      },
      tools: {
        definitions: [{ name: 'bash', description: 'run', inputSchema: { type: 'object' } }],
        execute: async (call): Promise<ToolResult> => {
          executedCount += 1
          return { callId: call.id, status: 'error', output: 'exitCode=1: missing module' }
        },
      },
      trace: {
        append: async (r) => {
          records.push(structuredClone(r))
        },
      },
    }

    const hook = createDoomLoopHook({
      errorRepeatThreshold: 3,
      onDetect: (ev) => detections.push(ev),
    })

    const result = await runLoop('修复构建', ports, {
      systemPrompt: '你是助手。',
      budget: baseBudget,
      hooks: [hook],
    })

    // 真实工具只执行了前 3 次；第 4、5 次被 beforeTool 短路拦截，绝未触发底层工具
    expect(executedCount).toBe(3)
    expect(detections.map(d => d.stage)).toEqual(['nudge', 'block', 'block', 'wrap_up'])

    // 第 4 次模型请求保持 System Prompt 字节稳定（保 KV Cache），并在尾部追加纠偏提醒
    expect(requests[3]!.messages[0]).toEqual(requests[0]!.messages[0])
    const fourthTail = requests[3]!.messages.at(-1)
    expect(fourthTail?.role === 'user' && fourthTail.content).toContain('[纠偏提醒]')

    // 第 6 次模型请求为无工具强制收尾，同样尾插提醒不破坏 System Prompt 前缀
    expect(requests[5]!.tools).toEqual([])
    expect(requests[5]!.messages[0]).toEqual(requests[0]!.messages[0])
    const finalTail = requests[5]!.messages.at(-1)
    expect(finalTail?.role === 'user' && finalTail.content).toContain('死循环保护已触发')

    // 最终诚实标记为 error + doom_loop_detected，同时保留模型优雅收尾总结
    expect(result.stopReason).toBe('error')
    expect(result.detail).toBe('doom_loop_detected')
    expect(result.output).toContain('缺失依赖')

    const hookEvents = records.filter(r => r.type === 'hook_event')
    expect(hookEvents.length).toBeGreaterThanOrEqual(4)
  })

  it('does NOT false-positive on paginated read_file or re-checking after a successful edit_file', async () => {
    const detections: DoomLoopDetectionEvent[] = []
    const hook = createDoomLoopHook({ sameObservationThreshold: 3, onDetect: d => detections.push(d) })

    // 连续翻页读取不同 offset，绝不误报
    for (let i = 0; i < 6; i += 1) {
      const call: ToolCall = { id: `r-${i}`, name: 'read_file', arguments: { path: 'big.ts', offset: i * 100 + 1, limit: 100 } }
      expect(hook.beforeTool?.({ roundId: 'round-1', step: i, call })).toEqual({ action: 'allow' })
      expect(
        hook.afterTool?.({
          roundId: 'round-1',
          step: i,
          call,
          result: { callId: call.id, status: 'success', output: `chunk-${i}` },
          durationMs: 2,
        }),
      ).toEqual({ action: 'continue' })
    }
    expect(detections).toHaveLength(0)

    // 读取两次相同结果 -> 中间成功 edit_file -> 再读取相同结果，不应误判
    const readCall: ToolCall = { id: 'rc', name: 'bash', arguments: { command: 'pnpm test' } }
    for (let i = 0; i < 2; i += 1) {
      hook.afterTool?.({
        roundId: 'round-2',
        step: i,
        call: { ...readCall, id: `t-${i}` },
        result: { callId: `t-${i}`, status: 'error', output: 'fail-A' },
        durationMs: 10,
      })
    }
    hook.afterTool?.({
      roundId: 'round-2',
      step: 2,
      call: { id: 'e-1', name: 'edit_file', arguments: { path: 'a.ts', oldText: '1', newText: '2' } },
      result: { callId: 'e-1', status: 'success', output: 'edited' },
      durationMs: 5,
    })
    const afterReCheck = hook.afterTool?.({
      roundId: 'round-2',
      step: 3,
      call: { ...readCall, id: 't-3' },
      result: { callId: 't-3', status: 'error', output: 'fail-A' },
      durationMs: 10,
    })
    expect(afterReCheck).toEqual({ action: 'continue' })
    expect(detections).toHaveLength(0)
  })

  it('detects A-B-A-B ping-pong oscillation across 3 cycles and escalates cleanly', () => {
    const detections: DoomLoopDetectionEvent[] = []
    const hook = createDoomLoopHook({ pingPongCycles: 3, onDetect: d => detections.push(d) })
    const callA: ToolCall = { id: 'a', name: 'grep', arguments: { pattern: 'foo' } }
    const callB: ToolCall = { id: 'b', name: 'glob', arguments: { pattern: '*.ts' } }

    let lastDecision: unknown
    for (let i = 0; i < 6; i += 1) {
      const current = i % 2 === 0 ? { ...callA, id: `a-${i}` } : { ...callB, id: `b-${i}` }
      lastDecision = hook.afterTool?.({
        roundId: 'round-pp',
        step: i,
        call: current,
        result: { callId: current.id, status: 'success', output: i % 2 === 0 ? 'no matches' : 'a.ts' },
        durationMs: 1,
      })
    }
    expect(lastDecision).toMatchObject({ action: 'inject_reminder', reason: 'doom_loop_nudge:ping_pong' })
    expect(detections.at(-1)?.pattern).toBe('ping_pong')

    // 下一步继续发 A 时应直接被 Block
    const blocked = hook.beforeTool?.({ roundId: 'round-pp', step: 6, call: { ...callA, id: 'a-6' } })
    expect(blocked).toMatchObject({ action: 'block', reason: 'doom_loop_block:ping_pong' })
  })

  it('isolates crashing hooks and supports reactive compaction once on context_length ModelError', async () => {
    const assembleCalls: ContextInput[] = []
    const records: LoopTraceRecord[] = []
    let invokeCount = 0

    const flakyHook: LoopHooks = {
      name: 'flaky-observer',
      beforeModel() {
        throw new Error('observer_boom')
      },
    }

    const ports: LoopPorts = {
      context: {
        assemble: async (input) => {
          assembleCalls.push(structuredClone(input))
          const messages: Message[] = [{ role: 'system', content: input.systemPrompt }, ...input.messages]
          return input.forceCompact ? [messages[0]!, messages.at(-1)!] : messages
        },
      },
      model: {
        modelId: 'scripted',
        thinkingModes: ['disabled'],
        prepare: async () => ({
          snapshot: { attempt: invokeCount + 1 },
          invoke: async () => {
            invokeCount += 1
            if (invokeCount === 1) {
              throw new ModelError('context_length', 'model_context_length_413', {
                statusCode: 413,
                retryable: false,
              })
            }
            return makeStopResp('压缩后成功回答。')
          },
        }),
      },
      tools: { definitions: [], execute: vi.fn() },
      trace: { append: async (r) => { records.push(structuredClone(r)) } },
    }

    const opts: LoopOptions = {
      systemPrompt: 'sys',
      budget: baseBudget,
      hooks: [flakyHook],
      reactiveCompaction: true,
      maxReactiveCompactions: 1,
    }
    const res = await runLoop('你好', ports, opts)

    expect(res.stopReason).toBe('completed')
    expect(res.output).toBe('压缩后成功回答。')
    expect(assembleCalls).toHaveLength(2)
    expect(assembleCalls[0]?.forceCompact).toBeUndefined()
    expect(assembleCalls[1]?.forceCompact).toBe(true)
    expect(records.some(r => r.type === 'hook_event' && r.action === 'hook_error')).toBe(true)
    expect(records.some(r => r.type === 'hook_event' && r.phase === 'reactive_compaction')).toBe(true)
  })
})
