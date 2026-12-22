import { describe, expect, it } from 'vitest'
import { createBaselineRuntime } from './index.js'

describe('recipes/baseline', () => {
  it('runs input through assembled Cordis plugins and disposes cleanly & idempotently', async () => {
    const events: string[] = []
    const runtime = await createBaselineRuntime({
      onLifecycleLog: (msg) => events.push(msg),
    })

    expect(runtime.getStatus()).toBe('idle')
    const result = await runtime.run('ping')
    expect(result.stopReason).toBe('completed')
    expect(result.output).toBe('[probe:echo] echo(ping)')
    expect(runtime.getStatus()).toBe('idle')

    // 多次调用 dispose 应保持幂等且触发完整清理
    await Promise.all([runtime.dispose(), runtime.dispose()])
    expect(runtime.getStatus()).toBe('disposed')
    expect(events).toEqual([
      'service:probe:mounted',
      'handler:echo:registered',
      'handler:echo:cleaned',
      'service:probe:disposed',
    ])

    // 已销毁的运行时不再执行任务
    const afterDispose = await runtime.run('after')
    expect(afterDispose.stopReason).toBe('error')
  })

  it('returns cancelled immediately when AbortSignal is already aborted', async () => {
    const runtime = await createBaselineRuntime()
    const controller = new AbortController()
    controller.abort()

    const result = await runtime.run('hello', controller.signal)
    expect(result.stopReason).toBe('cancelled')

    await runtime.dispose()
  })
})
