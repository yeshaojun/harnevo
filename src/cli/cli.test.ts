import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { parseCliArgs, runCli } from './index.js'

describe('cli/args', () => {
  it('parses repl, run, leading --, help and invalid commands', () => {
    expect(parseCliArgs([])).toEqual({ mode: 'repl' })
    expect(parseCliArgs(['run', 'ping'])).toEqual({ mode: 'run', prompt: 'ping' })
    expect(parseCliArgs(['--', 'run', 'hello', 'world'])).toEqual({
      mode: 'run',
      prompt: 'hello world',
    })
    expect(parseCliArgs(['--help'])).toEqual({ mode: 'help' })
    expect(parseCliArgs(['run', '   ']).mode).toBe('error')
    expect(parseCliArgs(['unknown']).mode).toBe('error')
  })
})

describe('cli/runner', () => {
  it('executes single-shot run and cleans up Cordis runtime completely', async () => {
    const out: string[] = []
    const err: string[] = []

    const exitCode = await runCli(['run', 'ping'], {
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

  it('runs interactive REPL lines and disposes cleanly on /exit', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const out: string[] = []

    input.end('hello repl\n/exit\n')

    const exitCode = await runCli([], {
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

    const exitCode = await runCli([], {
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
