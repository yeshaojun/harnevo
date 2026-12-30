import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { parseCliArgs, runCli } from './index.js'
import { createBaselineRuntime } from '../recipes/baseline/index.js'
import type { WorkbenchServer } from '../web/index.js'

// Why: CLI 行为测试显式注入旧探针与本地替身；不能因本机 .env 已填写而意外调用真实付费模型或拉起真实浏览器。
const probeRuntime = (onLifecycleLog: (message: string) => void) => createBaselineRuntime({ onLifecycleLog })

describe('cli/args', () => {
  it('defaults to web ask mode and parses --permission, legacy --mode, web flags, chat/repl, run, leading --, help and invalid commands', () => {
    expect(parseCliArgs([])).toEqual({
      mode: 'web',
      harnessMode: 'coding',
      permissionMode: 'ask',
      open: true,
    })
    expect(parseCliArgs(['web', '--port', '18739', '--no-open', '--mode', 'coding'])).toEqual({
      mode: 'web',
      harnessMode: 'coding',
      permissionMode: 'full-auto',
      port: 18739,
      open: false,
    })
    expect(parseCliArgs(['-p', '8080', '--permission', 'ask'])).toEqual({
      mode: 'web',
      harnessMode: 'coding',
      permissionMode: 'ask',
      port: 8080,
      open: true,
    })
    expect(parseCliArgs(['-p', '8080', '-m', 'coding'])).toEqual({
      mode: 'web',
      harnessMode: 'coding',
      permissionMode: 'full-auto',
      port: 8080,
      open: true,
    })
    expect(parseCliArgs(['--port=9090', '--no-open', '--permission=auto-edit'])).toEqual({
      mode: 'web',
      harnessMode: 'coding',
      permissionMode: 'auto-edit',
      port: 9090,
      open: false,
    })
    expect(parseCliArgs(['web', '--context', 'basic', '--no-open'])).toEqual({
      mode: 'web',
      harnessMode: 'coding',
      permissionMode: 'ask',
      contextStrategy: 'basic',
      open: false,
    })
    expect(parseCliArgs(['web', '--memory', 'mind', '--no-open'])).toEqual({
      mode: 'web',
      harnessMode: 'coding',
      permissionMode: 'ask',
      memoryMode: 'mind',
      open: false,
    })
    expect(parseCliArgs(['chat', '--memory=fast'])).toEqual({
      mode: 'repl',
      harnessMode: 'coding',
      permissionMode: 'ask',
      memoryMode: 'fast',
    })
    expect(parseCliArgs(['run', '--memory', 'off', 'ping'])).toEqual({
      mode: 'run',
      harnessMode: 'coding',
      permissionMode: 'ask',
      memoryMode: 'off',
      prompt: 'ping',
    })
    expect(parseCliArgs(['--memory', 'invalid']).mode).toBe('error')
    expect(parseCliArgs(['--context', 'invalid']).mode).toBe('error')
    expect(parseCliArgs(['--port=9090', '--no-open', '--mode=read-only'])).toEqual({
      mode: 'web',
      harnessMode: 'coding',
      permissionMode: 'ask',
      port: 9090,
      open: false,
    })
    expect(parseCliArgs(['chat'])).toEqual({
      mode: 'repl',
      harnessMode: 'coding',
      permissionMode: 'ask',
    })
    expect(parseCliArgs(['chat', '--mode', 'coding'])).toEqual({
      mode: 'repl',
      harnessMode: 'coding',
      permissionMode: 'full-auto',
    })
    expect(parseCliArgs(['chat', '--permission', 'ask'])).toEqual({
      mode: 'repl',
      harnessMode: 'coding',
      permissionMode: 'ask',
    })
    expect(parseCliArgs(['chat', '--resume'])).toEqual({
      mode: 'repl',
      harnessMode: 'coding',
      permissionMode: 'ask',
      resume: 'latest',
    })
    expect(parseCliArgs(['chat', '--resume', 'sess-123', '--permission', 'auto-edit'])).toEqual({
      mode: 'repl',
      harnessMode: 'coding',
      permissionMode: 'auto-edit',
      resume: 'sess-123',
    })
    expect(parseCliArgs(['repl'])).toEqual({
      mode: 'repl',
      harnessMode: 'coding',
      permissionMode: 'ask',
    })
    expect(parseCliArgs(['run', 'ping'])).toEqual({
      mode: 'run',
      harnessMode: 'coding',
      permissionMode: 'ask',
      prompt: 'ping',
    })
    expect(parseCliArgs(['run', '--mode', 'coding', 'fix', 'bug'])).toEqual({
      mode: 'run',
      harnessMode: 'coding',
      permissionMode: 'full-auto',
      prompt: 'fix bug',
    })
    expect(parseCliArgs(['run', '--permission', 'auto-edit', 'edit', 'doc'])).toEqual({
      mode: 'run',
      harnessMode: 'coding',
      permissionMode: 'auto-edit',
      prompt: 'edit doc',
    })
    expect(parseCliArgs(['--', 'run', 'hello', 'world'])).toEqual({
      mode: 'run',
      harnessMode: 'coding',
      permissionMode: 'ask',
      prompt: 'hello world',
    })
    expect(parseCliArgs(['-C', '/tmp/proj-a', '--no-open'])).toEqual({
      mode: 'web',
      harnessMode: 'coding',
      permissionMode: 'ask',
      workspace: '/tmp/proj-a',
      open: false,
    })
    expect(parseCliArgs(['chat', '--workspace=/tmp/proj-b', '--resume'])).toEqual({
      mode: 'repl',
      harnessMode: 'coding',
      permissionMode: 'ask',
      workspace: '/tmp/proj-b',
      resume: 'latest',
    })
    expect(parseCliArgs(['run', '-C', '/tmp/proj-c', 'check', 'status'])).toEqual({
      mode: 'run',
      harnessMode: 'coding',
      permissionMode: 'ask',
      workspace: '/tmp/proj-c',
      prompt: 'check status',
    })
    expect(parseCliArgs(['--help'])).toEqual({ mode: 'help' })
    expect(parseCliArgs(['run', '   ']).mode).toBe('error')
    expect(parseCliArgs(['web', '--port', '99999']).mode).toBe('error')
    expect(parseCliArgs(['--mode', 'unsafe']).mode).toBe('error')
    expect(parseCliArgs(['--permission', 'yolo']).mode).toBe('error')
    expect(parseCliArgs(['unknown']).mode).toBe('error')
  })
})

describe('cli/runner', () => {
  it('starts local web workbench by default, opens browser and shuts down cleanly on SIGINT', async () => {
    const out: string[] = []
    const err: string[] = []
    let triggerSigint: (() => void) | undefined
    const closeSpy = vi.fn(async () => {})
    const openSpy = vi.fn(async () => true)
    const startSpy = vi.fn(async (opts): Promise<WorkbenchServer> => {
      expect(opts.mode).toBe('coding')
      expect(opts.permissionMode).toBe('full-auto')
      expect(opts.workspaceRoot).toBe('/tmp/demo-ws')
      expect(opts.port).toBe(18739)
      return {
        url: 'http://127.0.0.1:18739',
        host: '127.0.0.1',
        port: 18739,
        sessionToken: 'fixture-token',
        getState: async () => ({
          mode: 'coding',
          permissionMode: 'full-auto',
          sessionGrants: [],
          pendingApproval: null,
          toolNames: ['read_file', 'glob', 'grep', 'write_file', 'edit_file', 'bash'],
          workspaceName: 'demo-ws',
          workspaceRoot: '/tmp/demo-ws',
          runsDirectoryName: 'runs',
          runtimeReady: true,
          thinking: 'enabled',
          activeRun: null,
          traceCount: 0,
        }),
        close: closeSpy,
      }
    })

    const running = runCli(['--port', '18739', '--mode', 'coding'], {
      workspaceRoot: '/tmp/demo-ws',
      startWorkbench: startSpy,
      openBrowser: openSpy,
      writeOut: line => out.push(line),
      writeErr: line => err.push(line),
      registerSigint: (handler) => {
        triggerSigint = handler
        return () => {}
      },
      registerSigterm: () => () => {},
    })

    await vi.waitFor(() => expect(openSpy).toHaveBeenCalledWith('http://127.0.0.1:18739'))
    expect(out.join('\n')).toContain('http://127.0.0.1:18739')
    expect(out.join('\n')).toContain('/tmp/demo-ws')
    triggerSigint?.()

    const exitCode = await running
    expect(exitCode).toBe(0)
    expect(err).toEqual([])
    expect(closeSpy).toHaveBeenCalledTimes(1)
  })

  it('executes single-shot run and cleans up Cordis runtime completely', async () => {
    const out: string[] = []
    const err: string[] = []

    const exitCode = await runCli(['run', 'ping'], {
      createRuntime: probeRuntime,
      writeOut: (line) => out.push(line),
      writeErr: (line) => err.push(line),
    })

    expect(exitCode).toBe(0)
    expect(err).toEqual([])
    expect(out).toContain('[lifecycle] service:probe:mounted')
    expect(out).toContain('[lifecycle] handler:echo:registered')
    expect(out).toContain('[probe:echo] echo(ping)')
    expect(out).toContain('[lifecycle] handler:echo:cleaned')
    expect(out).toContain('[lifecycle] service:probe:disposed')
  })

  it('returns non-zero exit code on invalid CLI arguments', async () => {
    const err: string[] = []
    const exitCode = await runCli(['run'], {
      writeOut: () => {},
      writeErr: (line) => err.push(line),
    })

    expect(exitCode).toBe(1)
    expect(err.join('\n')).toContain('缺少输入内容')
  })

  it('runs interactive REPL via chat command and disposes cleanly on /exit', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const out: string[] = []

    input.end('hello repl\n/exit\n')

    const exitCode = await runCli(['chat'], {
      createRuntime: probeRuntime,
      input,
      output,
      writeOut: (line) => out.push(line),
      writeErr: () => {},
      registerSigint: () => () => {},
    })

    expect(exitCode).toBe(0)
    expect(out).toContain('[probe:echo] echo(hello repl)')
    expect(out).toContain('[lifecycle] handler:echo:cleaned')
    expect(out).toContain('[lifecycle] service:probe:disposed')
  })

  it('disposes cleanly when piped REPL stream reaches EOF without /exit', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const out: string[] = []

    input.end('first\nsecond\n')

    const exitCode = await runCli(['repl'], {
      createRuntime: probeRuntime,
      input,
      output,
      writeOut: (line) => out.push(line),
      writeErr: () => {},
      registerSigint: () => () => {},
    })

    expect(exitCode).toBe(0)
    expect(out).toContain('[probe:echo] echo(first)')
    expect(out).toContain('[probe:echo] echo(second)')
    expect(out).toContain('[lifecycle] handler:echo:cleaned')
    expect(out).toContain('[lifecycle] service:probe:disposed')
    expect(out).toContain('已安全退出并完成资源清理。')
  })

  it('prints detailed cache hit/write stats in [usage] and aggregates session usage in /usage', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const out: string[] = []
    let turn = 0

    const mockRuntime = async () => ({
      async run(prompt: string) {
        turn += 1
        return {
          output: `reply:${prompt}`,
          stopReason: 'completed' as const,
          durationMs: 12,
          usage:
            turn === 1
              ? { inputTokens: 1_000, outputTokens: 200, cachedInputTokens: 600, cacheCreationInputTokens: 150 }
              : { inputTokens: 1_000, outputTokens: 100, cachedInputTokens: 900 },
        }
      },
      async dispose() {},
      getStatus: () => 'idle' as const,
    })

    input.end('first\nsecond\n/usage\n/exit\n')

    const exitCode = await runCli(['chat'], {
      createRuntime: mockRuntime,
      input,
      output,
      writeOut: (line) => out.push(line),
      writeErr: () => {},
      registerSigint: () => () => {},
    })

    expect(exitCode).toBe(0)
    const joined = out.join('\n')
    expect(joined).toContain('[usage] total=1200 input=1000 output=200 cached=600 uncached=400 cacheHit=60.0% cacheWrite=150')
    expect(joined).toContain('[usage] total=1100 input=1000 output=100 cached=900 uncached=100 cacheHit=90.0%')
    expect(joined).toContain('当前会话累计用量（2 轮）：总计 2,300 tok（输入 2,000 / 输出 300） | 缓存命中: 1,500 (75.0%) · 未命中输入: 500 · 缓存写入: 150')
  })

  it('supports /memory REPL commands for inspecting status, switching modes, consolidating, deleting slots, and clearing', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { createUnifiedRuntime } = await import('../recipes/unified/index.js')

    const tempWs = await mkdtemp(join(tmpdir(), 'harnevo-cli-mem-'))
    try {
      const transport = vi.fn<typeof fetch>(async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> }
        const sys = body.messages[0]?.content ?? ''
        const userMsg = body.messages.at(-1)?.content ?? ''
        if (sys.includes('异步心智状态巩固器')) {
          const epMatch = userMsg.match(/\[([^\s|\]]+)\s*\|/)
          const epId = epMatch?.[1] ?? 'unknown'
          return new Response(
            JSON.stringify({
              model: 'fixture-cli-mem',
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      operations: [
                        {
                          op: 'add',
                          dimension: 'shared.project_rules',
                          content: '日期处理统一调用 @pay/time-kit',
                          epistemic: 'observed',
                          source_episode_ids: [epId],
                        },
                      ],
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 40, completion_tokens: 20 },
            }),
          )
        }
        return new Response(
          JSON.stringify({
            model: 'fixture-cli-mem',
            choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '已记住该规范。' } }],
            usage: { prompt_tokens: 30, completion_tokens: 10 },
          }),
        )
      })

      const input = new PassThrough()
      const output = new PassThrough()
      const out: string[] = []

      input.end(
        [
          '我们团队日期处理统一用 @pay/time-kit',
          '/memory consolidate',
          '/memory',
          '/memory mode mind',
          '/memory delete s1',
          '/memory clear',
          '/exit',
          '',
        ].join('\n'),
      )

      const exitCode = await runCli(['chat', '--memory', 'auto'], {
        workspaceRoot: tempWs,
        createRuntime: async (_log, _mode, permissionMode, contextStrategy, memoryMode) =>
          createUnifiedRuntime({
            workspaceRoot: tempWs,
            permissionMode: permissionMode ?? 'ask',
            contextStrategy: contextStrategy ?? 'managed',
            memory: { mode: memoryMode ?? 'auto', autoConsolidateEveryTurns: 0 },
            model: {
              baseUrl: 'https://fixture.invalid/v1',
              apiKey: 'sk-cli-mem-test',
              modelId: 'fixture-cli-mem',
              reasoningEffort: 'high',
              fetch: transport,
            },
          }),
        input,
        output,
        writeOut: (line) => out.push(line),
        writeErr: () => {},
        registerSigint: () => () => {},
      })

      expect(exitCode).toBe(0)
      const joined = out.join('\n')
      expect(joined).toContain('记忆巩固完成：处理 2 条情节')
      expect(joined).toContain('[s1] shared.project_rules')
      expect(joined).toContain('日期处理统一调用 @pay/time-kit')
      expect(joined).toContain('已切换长期记忆模式为：mind（全量心智推理）')
      expect(joined).toContain('已删除记忆状态槽 [s1]')
      expect(joined).toContain('已清空当前项目的全部记忆状态槽与原始情节库')
    } finally {
      await rm(tempWs, { recursive: true, force: true })
    }
  })
})
