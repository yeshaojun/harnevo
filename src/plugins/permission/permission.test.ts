/**
 * 权限治理插件契约与行为测试：
 * 覆盖四档策略矩阵、兼容别名、定义可见性过滤、中间件 Fail-Closed 拦截、
 * 人工审批（allow_once / allow_session / deny）、切换模式清空会话授权、
 * 审批取消不触发工具副作用，以及与 BashSafetyMiddleware 联动时高危底线不可绕过。
 */

import { Context, type Component } from 'cordis'
import { describe, expect, it, vi } from 'vitest'
import { runLoop, type LoopPorts, type ModelResponse } from '../../kernel/index.js'
import { createTextRedactor } from '../redaction/index.js'
import { createBashSafetyPlugin } from '../tool-bash/index.js'
import { ToolRegistry, type ToolSpec } from '../tool-registry/index.js'
import {
  PermissionController,
  createPermissionPlugin,
  evaluatePermission,
  normalizePermissionMode,
  type ApprovalRequest,
} from './index.js'

function makeTool(
  name: string,
  sideEffect: ToolSpec['sideEffect'],
  onExecute: (args: Record<string, unknown>) => string = () => `${name}:ok`,
): ToolSpec<Record<string, unknown>> {
  return {
    definition: {
      name,
      description: `tool ${name}`,
      inputSchema: { type: 'object' },
    },
    sideEffect,
    idempotent: sideEffect === 'read_only',
    validate(raw) {
      return { ok: true, data: (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown> }
    },
    async execute(args) {
      return { status: 'success', output: onExecute(args) }
    },
  }
}

describe('plugins/permission', () => {
  it('normalizes permission modes including legacy read-only/coding aliases and enforces three-tier policy matrix', () => {
    expect(normalizePermissionMode('ask')).toBe('ask')
    expect(normalizePermissionMode('auto-edit')).toBe('auto-edit')
    expect(normalizePermissionMode('full-auto')).toBe('full-auto')
    expect(normalizePermissionMode('coding')).toBe('full-auto')
    expect(normalizePermissionMode('CODING')).toBe('full-auto')
    expect(normalizePermissionMode('read-only')).toBe('ask')
    expect(normalizePermissionMode('readonly')).toBe('ask')
    expect(normalizePermissionMode('invalid')).toBeNull()

    expect(evaluatePermission('ask', 'read_only').decision).toBe('allow')
    expect(evaluatePermission('ask', 'write').decision).toBe('ask')
    expect(evaluatePermission('ask', 'exec').decision).toBe('ask')

    expect(evaluatePermission('auto-edit', 'read_only').decision).toBe('allow')
    expect(evaluatePermission('auto-edit', 'write').decision).toBe('allow')
    expect(evaluatePermission('auto-edit', 'exec').decision).toBe('ask')

    expect(evaluatePermission('full-auto', 'read_only').decision).toBe('allow')
    expect(evaluatePermission('full-auto', 'write').decision).toBe('allow')
    expect(evaluatePermission('full-auto', 'exec').decision).toBe('allow')
  })

  it('defaults to ask mode with Fail-Closed protection when no approvalHandler is attached, and switches cleanly to auto-edit', async () => {
    const root = new Context()
    const writeSpy = vi.fn(() => 'written')
    const execSpy = vi.fn(() => 'executed')
    const controller = new PermissionController()
    expect(controller.getMode()).toBe('ask')

    const regFiber = root.use(ToolRegistry)
    const registry = await regFiber
    const permFiber = root.use(createPermissionPlugin(controller))
    const toolsPlugin: Component.Object<void> = {
      name: 'test-tools',
      inject: ['tools'],
      apply(ctx) {
        ctx.tools.register(makeTool('read_file', 'read_only'))
        ctx.tools.register(makeTool('write_file', 'write', writeSpy))
        ctx.tools.register(makeTool('bash', 'exec', execSpy))
      },
    }
    const toolsFiber = root.use(toolsPlugin)
    await Promise.all([permFiber, toolsFiber])

    // ask 下全部工具可见；只读放行，未配置审批器时 write/bash 严格 Fail-Closed 拒绝
    expect(registry.definitions.map(d => d.name)).toEqual(['read_file', 'write_file', 'bash'])

    const readRes = await registry.execute({ id: 'c1', name: 'read_file', arguments: { path: 'a.txt' } }, new AbortController().signal, 4096)
    const writeRes = await registry.execute({ id: 'c2', name: 'write_file', arguments: { path: 'a.txt' } }, new AbortController().signal, 4096)
    const bashRes = await registry.execute({ id: 'c3', name: 'bash', arguments: { command: 'echo hi' } }, new AbortController().signal, 4096)
    expect(readRes.status).toBe('success')
    expect(writeRes.status).toBe('error')
    expect(writeRes.output).toContain('permission_denied[approval_required]')
    expect(bashRes.status).toBe('error')
    expect(bashRes.output).toContain('permission_denied[approval_required]')
    expect(writeSpy).not.toHaveBeenCalled()
    expect(execSpy).not.toHaveBeenCalled()

    // 切换到 auto-edit 后，write 自动放行，bash 仍走 Fail-Closed（无审批器）
    controller.setMode('auto-edit')
    const writeAllowed = await registry.execute({ id: 'c4', name: 'write_file', arguments: { path: 'a.txt' } }, new AbortController().signal, 4096)
    expect(writeAllowed.status).toBe('success')
    expect(writeSpy).toHaveBeenCalledTimes(1)

    const bashNoHandler = await registry.execute({ id: 'c5', name: 'bash', arguments: { command: 'echo hi' } }, new AbortController().signal, 4096)
    expect(bashNoHandler.status).toBe('error')
    expect(bashNoHandler.output).toContain('permission_denied[approval_required]')
    expect(execSpy).not.toHaveBeenCalled()

    // 卸载权限插件后中间件自动回收
    await permFiber.dispose()
    const bashAfterDispose = await registry.execute({ id: 'c6', name: 'bash', arguments: { command: 'echo hi' } }, new AbortController().signal, 4096)
    expect(bashAfterDispose.status).toBe('success')

    await Promise.all([toolsFiber.dispose(), regFiber.dispose()])
  })

  it('supports interactive allow_once, allow_session, deny, secret redaction, mode switch grant reset, and abort safety', async () => {
    const secret = 'SUPER_SECRET_KEY_98765'
    const capturedRequests: ApprovalRequest[] = []
    const writeSpy = vi.fn(() => 'written')

    const controller = new PermissionController({
      initialMode: 'ask',
      approvalHandler: async (request, signal) => {
        capturedRequests.push(request)
        if (request.callId === 'c-deny') {
          return { decision: 'deny', reason: '不要改动该文件' }
        }
        if (request.callId === 'c-once') {
          return { decision: 'allow_once' }
        }
        if (request.callId === 'c-session') {
          return { decision: 'allow_session' }
        }
        if (request.callId === 'c-abort') {
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted_during_approval')), { once: true })
          })
        }
        return { decision: 'deny' }
      },
    })

    const root = new Context()
    const regFiber = root.use(ToolRegistry, { redactText: createTextRedactor([secret]) })
    const registry = await regFiber
    const permFiber = root.use(createPermissionPlugin(controller))
    const toolsFiber = root.use({
      name: 'test-write',
      inject: ['tools'],
      apply(ctx) {
        ctx.tools.register(makeTool('write_file', 'write', writeSpy))
      },
    })
    await Promise.all([permFiber, toolsFiber])

    // 1. 拒绝审批：返回 user_denied 且脱敏请求中不含密钥
    const denyRes = await registry.execute(
      { id: 'c-deny', name: 'write_file', arguments: { path: 'a.txt', content: secret } },
      new AbortController().signal,
      4096,
    )
    expect(denyRes.status).toBe('error')
    expect(denyRes.output).toContain('permission_denied[user_denied]')
    expect(denyRes.output).toContain('不要改动该文件')
    expect(writeSpy).not.toHaveBeenCalled()
    expect(capturedRequests[0]?.argsPreview).not.toContain(secret)

    // 2. 允许一次：放行本次但不记住会话授权
    const onceRes = await registry.execute(
      { id: 'c-once', name: 'write_file', arguments: { path: 'a.txt' } },
      new AbortController().signal,
      4096,
    )
    expect(onceRes.status).toBe('success')
    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(controller.hasSessionGrant('write_file')).toBe(false)

    // 3. 本会话放行：后续同类工具免审批直接通过
    const sessionRes1 = await registry.execute(
      { id: 'c-session', name: 'write_file', arguments: { path: 'b.txt' } },
      new AbortController().signal,
      4096,
    )
    const sessionRes2 = await registry.execute(
      { id: 'c-session-2', name: 'write_file', arguments: { path: 'c.txt' } },
      new AbortController().signal,
      4096,
    )
    expect(sessionRes1.status).toBe('success')
    expect(sessionRes2.status).toBe('success')
    expect(writeSpy).toHaveBeenCalledTimes(3)
    expect(capturedRequests).toHaveLength(3)

    // 4. 切换模式后清空旧的会话授权，防止降权残留
    controller.setMode('auto-edit')
    controller.setMode('ask')
    expect(controller.listSessionGrants()).toEqual([])

    // 5. 审批等待期间被 AbortSignal 取消：向上抛出取消异常且绝不执行写工具
    const ac = new AbortController()
    const abortPromise = registry.execute(
      { id: 'c-abort', name: 'write_file', arguments: { path: 'd.txt' } },
      ac.signal,
      4096,
    )
    ac.abort()
    await expect(abortPromise).rejects.toThrow()
    expect(writeSpy).toHaveBeenCalledTimes(3)

    await Promise.all([toolsFiber.dispose(), permFiber.dispose(), regFiber.dispose()])
  })

  it('always runs BashSafetyMiddleware before PermissionMiddleware so high-risk commands never reach approval or full-auto', async () => {
    const approvalSpy = vi.fn(async () => ({ decision: 'allow_session' as const }))
    const execSpy = vi.fn(() => 'should-never-run')
    const controller = new PermissionController({ initialMode: 'ask', approvalHandler: approvalSpy })

    const root = new Context()
    const regFiber = root.use(ToolRegistry)
    const registry = await regFiber
    // 高危拦截先挂载，权限治理后挂载
    const safetyFiber = root.use(createBashSafetyPlugin())
    const permFiber = root.use(createPermissionPlugin(controller))
    const bashFiber = root.use({
      name: 'mock-bash',
      inject: ['tools'],
      apply(ctx) {
        ctx.tools.register(makeTool('bash', 'exec', execSpy))
      },
    })
    await Promise.all([safetyFiber, permFiber, bashFiber])

    // ask 模式下高危命令直接被安全底线拦截，不弹审批
    const blockedAsk = await registry.execute(
      { id: 'b1', name: 'bash', arguments: { command: 'rm -rf /' } },
      new AbortController().signal,
      4096,
    )
    expect(blockedAsk.status).toBe('error')
    expect(blockedAsk.output).toContain('command_blocked[destructive_rm]')
    expect(approvalSpy).not.toHaveBeenCalled()
    expect(execSpy).not.toHaveBeenCalled()

    // 即便切换到 full-auto 且授予了会话放行，高危命令仍被硬拦截
    controller.setMode('full-auto')
    controller.grantSession('bash')
    const blockedFullAuto = await registry.execute(
      { id: 'b2', name: 'bash', arguments: { command: 'cat .env' } },
      new AbortController().signal,
      4096,
    )
    expect(blockedFullAuto.status).toBe('error')
    expect(blockedFullAuto.output).toContain('command_blocked[env_or_secret_dump]')
    expect(execSpy).not.toHaveBeenCalled()

    await Promise.all([bashFiber.dispose(), permFiber.dispose(), safetyFiber.dispose(), regFiber.dispose()])
  })

  it('decouples human approval wait from kernel toolTimeoutMs and reports explicit approval_timeout without executing tool', async () => {
    const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
    const writeSpy = vi.fn(() => 'written-after-slow-approval')

    // 1. 联调 runLoop + ToolRegistry + PermissionController：审批等 95ms > toolTimeoutMs(40ms) 仍成功写入
    const controller = new PermissionController({
      initialMode: 'ask',
      approvalHandler: async () => {
        await sleep(95)
        return { decision: 'allow_once' }
      },
    })
    const root = new Context()
    const regFiber = root.use(ToolRegistry)
    const registry = await regFiber
    const permFiber = root.use(createPermissionPlugin(controller))
    const toolFiber = root.use({
      name: 'slow-approval-write',
      inject: ['tools'],
      apply(ctx) {
        ctx.tools.register(makeTool('write_file', 'write', writeSpy))
      },
    })
    await Promise.all([permFiber, toolFiber])

    try {
      const responses: ModelResponse[] = [
        {
          message: {
            role: 'assistant',
            content: '写入文件',
            toolCalls: [{ id: 'tc-1', name: 'write_file', arguments: { path: 'a.py', content: 'x = 1' } }],
          },
          finishReason: 'tool_calls',
          usage: { inputTokens: 100, outputTokens: 20 },
        },
        {
          message: { role: 'assistant', content: '已完成写入', toolCalls: [] },
          finishReason: 'stop',
          usage: { inputTokens: 120, outputTokens: 15 },
        },
      ]
      const ports: LoopPorts = {
        model: {
          modelId: 'mock',
          thinkingModes: ['disabled'],
          async prepare(request) {
            return {
              snapshot: { model: 'mock', ...request },
              async invoke() {
                return responses.shift()!
              },
            }
          },
        },
        context: {
          async assemble(input) {
            return [{ role: 'system', content: input.systemPrompt }, ...input.messages]
          },
        },
        tools: registry,
        trace: { async append() {} },
      }

      const loopRes = await runLoop('写文件', ports, {
        systemPrompt: 'test',
        budget: {
          maxSteps: 4,
          maxDurationMs: 5_000,
          modelTimeoutMs: 2_000,
          toolTimeoutMs: 40,
          maxOutputTokens: 256,
          maxTotalTokens: 10_000,
          maxToolOutputBytes: 4096,
        },
      })
      expect(loopRes.stopReason).toBe('completed')
      expect(loopRes.output).toBe('已完成写入')
      expect(writeSpy).toHaveBeenCalledTimes(1)

      // 2. 显式配置 approvalTimeoutMs 时，审批超时返回 not_executed 且清晰说明与文件大小/性能无关
      const timeoutWriteSpy = vi.fn(() => 'should-not-run')
      const timeoutController = new PermissionController({
        initialMode: 'ask',
        approvalTimeoutMs: 30,
        approvalHandler: (_req, signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('timed_out')), { once: true })
          }),
      })
      const root2 = new Context()
      const regFiber2 = root2.use(ToolRegistry)
      const registry2 = await regFiber2
      const permFiber2 = root2.use(createPermissionPlugin(timeoutController))
      const toolFiber2 = root2.use({
        name: 'timeout-write',
        inject: ['tools'],
        apply(ctx) {
          ctx.tools.register(makeTool('write_file', 'write', timeoutWriteSpy))
        },
      })
      await Promise.all([permFiber2, toolFiber2])
      try {
        const res = await registry2.execute(
          { id: 'tc-timeout', name: 'write_file', arguments: { path: 'big.py', content: 'pass' } },
          new AbortController().signal,
          4096,
        )
        expect(res.status).toBe('not_executed')
        expect(res.output).toContain('permission_denied[approval_timeout]')
        expect(res.output).toContain('尚未执行')
        expect(timeoutWriteSpy).not.toHaveBeenCalled()
      } finally {
        await Promise.all([toolFiber2.dispose(), permFiber2.dispose(), regFiber2.dispose()])
      }
    } finally {
      await Promise.all([toolFiber.dispose(), permFiber.dispose(), regFiber.dispose()])
    }
  })
})
