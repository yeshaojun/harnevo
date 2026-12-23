/**
 * Tool Registry 契约与行为测试：覆盖动态加载、Cordis 作用域自动回收、按名路由、
 * 延迟可见性、Fail-Closed 动态并发判定、洋葱中间件拦截、异常/取消兜底及出口脱敏裁剪。
 */

import { Context, type Component } from 'cordis'
import { describe, expect, it, vi } from 'vitest'
import { createTextRedactor } from '../redaction/index.js'
import { ToolRegistry, type ToolSpec } from './index.js'

function createSimpleTool(
  name: string,
  handler: (args: { text: string }) => Promise<string> | string,
  overrides: Partial<ToolSpec<{ text: string }>> = {},
): ToolSpec<{ text: string }> {
  return {
    definition: {
      name,
      description: `tool ${name}`,
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    },
    source: 'plugin',
    sideEffect: 'read_only',
    idempotent: true,
    validate(raw) {
      const obj = raw as Record<string, unknown> | null
      if (!obj || typeof obj !== 'object' || typeof obj.text !== 'string') {
        return { ok: false, code: 'invalid_arguments', message: 'text must be string' }
      }
      return { ok: true, data: { text: obj.text } }
    },
    async execute(args) {
      return { status: 'success', output: await handler(args) }
    },
    ...overrides,
  }
}

describe('plugins/tool-registry', () => {
  it('handles empty registry, dynamic plugin mounting, routing, and automatic fiber cleanup', async () => {
    const lifecycle: string[] = []
    const root = new Context()
    const registryFiber = root.use(ToolRegistry, { onLifecycleLog: e => lifecycle.push(e) })
    const registry = await registryFiber

    // 1. 空注册表路由未知工具
    expect(registry.definitions).toEqual([])
    const emptyRes = await registry.execute({ id: 'c0', name: 'missing', arguments: {} }, new AbortController().signal, 4096)
    expect(emptyRes).toEqual({ callId: 'c0', status: 'error', output: 'unknown_tool' })

    // 2. 通过两个独立 Cordis 插件动态注册工具
    const alphaPlugin: Component.Object<void> = {
      name: 'plugin-alpha',
      inject: ['tools'],
      apply(ctx) {
        ctx.tools.register(createSimpleTool('alpha', ({ text }) => `alpha:${text}`))
      },
    }
    const betaPlugin: Component.Object<void> = {
      name: 'plugin-beta',
      inject: ['tools'],
      apply(ctx) {
        ctx.tools.register(createSimpleTool('beta', ({ text }) => `beta:${text}`))
      },
    }

    const alphaFiber = root.use(alphaPlugin)
    const betaFiber = root.use(betaPlugin)
    await Promise.all([alphaFiber, betaFiber])

    expect(registry.definitions.map(d => d.name)).toEqual(['alpha', 'beta'])
    // 返回的 definitions 必须是深拷贝，篡改外部数组或对象不影响内部状态
    ;(registry.definitions[0] as { name: string }).name = 'hacked'
    expect(registry.definitions[0]?.name).toBe('alpha')

    // 精确路由
    const r1 = await registry.execute({ id: 'c1', name: 'alpha', arguments: { text: 'hi' } }, new AbortController().signal, 4096)
    const r2 = await registry.execute({ id: 'c2', name: 'beta', arguments: { text: 'ok' } }, new AbortController().signal, 4096)
    expect(r1).toEqual({ callId: 'c1', status: 'success', output: 'alpha:hi' })
    expect(r2).toEqual({ callId: 'c2', status: 'success', output: 'beta:ok' })

    // 3. 单独卸载 alpha 插件后自动从注册表回收，beta 不受影响，且 unknown_tool 提示当前可用工具
    await alphaFiber.dispose()
    expect(registry.has('alpha')).toBe(false)
    expect(registry.definitions.map(d => d.name)).toEqual(['beta'])
    const afterDispose = await registry.execute({ id: 'c3', name: 'alpha', arguments: { text: 'hi' } }, new AbortController().signal, 4096)
    expect(afterDispose.status).toBe('error')
    expect(afterDispose.output).toBe('unknown_tool (available: beta)')

    await registryFiber.dispose()
    expect(lifecycle).toContain('service:tools:mounted')
    expect(lifecycle).toContain('tool:alpha:registered')
    expect(lifecycle).toContain('tool:alpha:unregistered')
    expect(lifecycle).toContain('service:tools:disposed')
  })

  it('rejects duplicate registration and invalid tool names', async () => {
    const root = new Context()
    const fiber = root.use(ToolRegistry)
    const registry = await fiber

    registry.register(createSimpleTool('dup_tool', () => 'first'))
    expect(() => registry.register(createSimpleTool('dup_tool', () => 'second'))).toThrow('duplicate_tool:dup_tool')
    expect(() => registry.register(createSimpleTool('123 invalid', () => 'bad'))).toThrow('invalid_tool_name')

    await fiber.dispose()
  })

  it('supports deferred tool visibility with explicit activate and deactivate without leaking hidden names', async () => {
    const root = new Context()
    const fiber = root.use(ToolRegistry)
    const registry = await fiber

    registry.register(createSimpleTool('core_tool', () => 'core', { visibility: 'eager' }))
    registry.register(createSimpleTool('mcp__demo__search', ({ text }) => `found:${text}`, {
      source: 'mcp',
      visibility: 'deferred',
    }))

    // 初始仅暴露 eager 工具；未激活的 deferred 工具无法路由，且不出现在 available 提示中
    expect(registry.definitions.map(d => d.name)).toEqual(['core_tool'])
    expect(registry.list()).toHaveLength(2)
    expect(registry.get('mcp__demo__search')?.active).toBe(false)

    const blocked = await registry.execute(
      { id: 'd1', name: 'mcp__demo__search', arguments: { text: 'q' } },
      new AbortController().signal,
      4096,
    )
    expect(blocked.status).toBe('error')
    expect(blocked.output).toBe('unknown_tool (available: core_tool)')

    // 激活后立即可见且可路由
    expect(registry.activate('mcp__demo__search')).toBe(true)
    expect(registry.definitions.map(d => d.name)).toEqual(['core_tool', 'mcp__demo__search'])
    const ok = await registry.execute(
      { id: 'd2', name: 'mcp__demo__search', arguments: { text: 'q' } },
      new AbortController().signal,
      4096,
    )
    expect(ok).toEqual({ callId: 'd2', status: 'success', output: 'found:q' })

    // 停用后重新隐藏（对 eager 工具 deactivate 返回 false）
    expect(registry.deactivate('core_tool')).toBe(false)
    expect(registry.deactivate('mcp__demo__search')).toBe(true)
    expect(registry.definitions.map(d => d.name)).toEqual(['core_tool'])

    await fiber.dispose()
  })

  it('evaluates concurrency safety dynamically per parsed args and fails closed on invalid input', async () => {
    const root = new Context()
    const fiber = root.use(ToolRegistry)
    const registry = await fiber

    registry.register(
      createSimpleTool('shell', ({ text }) => text, {
        sideEffect: 'exec',
        idempotent: false,
        isConcurrencySafe: ({ text }) => text.startsWith('git status'),
      }),
    )
    registry.register(
      createSimpleTool('write_file', ({ text }) => text, {
        sideEffect: 'write',
        idempotent: false,
      }),
    )

    expect(registry.isConcurrencySafe({ id: '1', name: 'shell', arguments: { text: 'git status' } })).toBe(true)
    expect(registry.isConcurrencySafe({ id: '2', name: 'shell', arguments: { text: 'rm -rf dist' } })).toBe(false)
    // 参数校验失败一律 Fail-Closed
    expect(registry.isConcurrencySafe({ id: '3', name: 'shell', arguments: { wrong: 1 } })).toBe(false)
    // 写工具未覆写判定函数时默认返回 false
    expect(registry.isConcurrencySafe({ id: '4', name: 'write_file', arguments: { text: 'a' } })).toBe(false)
    // 未知工具返回 false
    expect(registry.isConcurrencySafe({ id: '5', name: 'ghost', arguments: {} })).toBe(false)

    await fiber.dispose()
  })

  it('runs onion middlewares in order, allows short-circuit blocking, and detaches on fiber dispose', async () => {
    const order: string[] = []
    const executeSpy = vi.fn(async ({ text }: { text: string }) => `ran:${text}`)
    const root = new Context()
    const fiber = root.use(ToolRegistry)
    const registry = await fiber

    registry.register(createSimpleTool('op', executeSpy))

    const auditFiber = root.use({
      name: 'mw-audit',
      inject: ['tools'],
      apply(ctx) {
        ctx.tools.useMiddleware(async (mctx, next) => {
          order.push(`audit:before:${mctx.tool.name}`)
          const res = await next()
          order.push(`audit:after:${res.status}`)
          return res
        })
      },
    })

    const guardFiber = root.use({
      name: 'mw-guard',
      inject: ['tools'],
      apply(ctx) {
        ctx.tools.useMiddleware(async (mctx, next) => {
          order.push('guard:check')
          if ((mctx.parsedArgs as { text: string }).text === 'forbidden') {
            return { status: 'error', output: 'approval_denied' }
          }
          return next()
        })
      },
    })
    await Promise.all([auditFiber, guardFiber])

    // 正常放行：audit:before -> guard:check -> tool -> audit:after
    const allowed = await registry.execute({ id: 'm1', name: 'op', arguments: { text: 'safe' } }, new AbortController().signal, 4096)
    expect(allowed).toEqual({ callId: 'm1', status: 'success', output: 'ran:safe' })
    expect(order).toEqual(['audit:before:op', 'guard:check', 'audit:after:success'])
    expect(executeSpy).toHaveBeenCalledTimes(1)

    // 拦截短路：跳过真实 tool.execute
    order.length = 0
    const denied = await registry.execute({ id: 'm2', name: 'op', arguments: { text: 'forbidden' } }, new AbortController().signal, 4096)
    expect(denied).toEqual({ callId: 'm2', status: 'error', output: 'approval_denied' })
    expect(executeSpy).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['audit:before:op', 'guard:check', 'audit:after:error'])

    // 卸载 guard 中间件后，原本被拦截的请求恢复放行
    await guardFiber.dispose()
    const afterDetach = await registry.execute({ id: 'm3', name: 'op', arguments: { text: 'forbidden' } }, new AbortController().signal, 4096)
    expect(afterDetach).toEqual({ callId: 'm3', status: 'success', output: 'ran:forbidden' })
    expect(executeSpy).toHaveBeenCalledTimes(2)

    await fiber.dispose()
  })

  it('enforces exit redaction, UTF-8 byte clipping, error containment, and abort propagation', async () => {
    const secret = 'sk-registry-secret-token-12345'
    const root = new Context()
    const fiber = root.use(ToolRegistry, { redactText: createTextRedactor([secret]) })
    const registry = await fiber

    registry.register(createSimpleTool('leaky', () => `包含敏感值 ${secret} ` + '中文内容'.repeat(30)))
    registry.register(createSimpleTool('boom', () => { throw new Error(`boom with ${secret}`) }))
    registry.register(createSimpleTool('slow', async () => 'done', {
      async execute(_args, ctx) {
        return new Promise((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
        })
      },
    }))

    // 1. 统一脱敏 + UTF-8 裁剪，无 U+FFFD 乱码，rawOutput 也已脱敏
    const clipped = await registry.execute({ id: 'e1', name: 'leaky', arguments: { text: 'x' } }, new AbortController().signal, 48)
    expect(clipped.status).toBe('success')
    expect(Buffer.byteLength(clipped.output)).toBeLessThanOrEqual(48)
    expect(clipped.output).toContain('[output truncated]')
    expect(clipped.output).not.toContain('\uFFFD')
    expect(clipped.output).not.toContain(secret)
    expect(clipped.rawOutput).toBeTruthy()
    expect(clipped.rawOutput).not.toContain(secret)

    // 2. 工具抛出未捕获异常时安全兜底为 error 并脱敏
    const failed = await registry.execute({ id: 'e2', name: 'boom', arguments: { text: 'x' } }, new AbortController().signal, 4096)
    expect(failed.status).toBe('error')
    expect(failed.output).toContain('[REDACTED]')
    expect(failed.output).not.toContain(secret)

    // 3. 参数校验失败稳定返回错误码
    const invalid = await registry.execute({ id: 'e3', name: 'leaky', arguments: { bad: true } }, new AbortController().signal, 4096)
    expect(invalid.status).toBe('error')
    expect(invalid.output).toContain('invalid_arguments')

    // 4. 取消信号必须向上透传而非吞成普通 error
    const controller = new AbortController()
    const running = registry.execute({ id: 'e4', name: 'slow', arguments: { text: 'x' } }, controller.signal, 4096)
    controller.abort()
    await expect(running).rejects.toThrow()

    await fiber.dispose()
  })
})
