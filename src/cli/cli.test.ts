import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { parseCliArgs, runCli } from './index.js'
import { createBaselineRuntime } from '../recipes/baseline/index.js'
import type { WorkbenchServer } from '../web/index.js'

// Why: CLI 行为测试显式注入旧探针与本地替身；不能因本机 .env 已填写而意外调用真实付费模型或拉起真实浏览器。
const probeRuntime = (onLifecycleLog: (message: string) => void) => createBaselineRuntime({ onLifecycleLog })

describe('cli/args', () => {
  it('defaults to web read-only mode and parses --mode, web flags, chat/repl, run, leading --, help and invalid commands', () => {
    expect(parseCliArgs([])).toEqual({ mode: 'web', harnessMode: 'read-only', open: true })
    expect(parseCliArgs(['web', '--port', '18739', '--no-open', '--mode', 'coding'])).toEqual({
      mode: 'web',
      harnessMode: 'coding',
      port: 18739,
      open: false,
    })
    expect(parseCliArgs(['-p', '8080', '-m', 'coding'])).toEqual({
      mode: 'web',
      harnessMode: 'coding',
      port: 8080,
      open: true,
    })
    expect(parseCliArgs(['--port=9090', '--no-open', '--mode=read-only'])).toEqual({
      mode: 'web',
      harnessMode: 'read-only',
      port: 9090,
      open: false,
    })
    expect(parseCliArgs(['chat'])).toEqual({ mode: 'repl', harnessMode: 'read-only' })
    expect(parseCliArgs(['chat', '--mode', 'coding'])).toEqual({ mode: 'repl', harnessMode: 'coding' })
    expect(parseCliArgs(['repl'])).toEqual({ mode: 'repl', harnessMode: 'read-only' })
    expect(parseCliArgs(['run', 'ping'])).toEqual({ mode: 'run', harnessMode: 'read-only', prompt: 'ping' })
    expect(parseCliArgs(['run', '--mode', 'coding', 'fix', 'bug'])).toEqual({
      mode: 'run',
      harnessMode: 'coding',
      prompt: 'fix bug',
    })
    expect(parseCliArgs(['--', 'run', 'hello', 'world'])).toEqual({
      mode: 'run',
      harnessMode: 'read-only',
      prompt: 'hello world',
    })
    expect(parseCliArgs(['--help'])).toEqual({ mode: 'help' })
    expect(parseCliArgs(['run', '   ']).mode).toBe('error')
    expect(parseCliArgs(['web', '--port', '99999']).mode).toBe('error')
    expect(parseCliArgs(['--mode', 'unsafe']).mode).toBe('error')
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
      expect(opts.workspaceRoot).toBe('/tmp/demo-ws')
      expect(opts.port).toBe(18739)
      return {
        url: 'http://127.0.0.1:18739',
        host: '127.0.0.1',
        port: 18739,
        sessionToken: 'fixture-token',
        getState: async () => ({
          mode: 'coding',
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
})
