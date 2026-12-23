/** 真实端口与 Cordis 装配的行为测试：所有 HTTP 都是显式替身，不读取本机模型配置。 */
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HarnessRuntime, LoopTraceRecord } from '../../kernel/index.js'
import { createReadonlyRuntime } from './index.js'

const fakeKey = 'sk-fixture-test-credential'
const reply = (content = '已根据 README 确认。') => new Response(JSON.stringify({
  model: 'fixture-model', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }], usage: { prompt_tokens: 40, completion_tokens: 10 },
}))
const requestTool = (path: string) => new Response(JSON.stringify({
  model: 'fixture-model', choices: [{ finish_reason: 'tool_calls', message: {
    role: 'assistant', content: null, reasoning_content: 'private-reasoning-fixture',
    tool_calls: [{ id: 'read-1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path }) } }],
  } }], usage: { prompt_tokens: 30, completion_tokens: 20 },
}))

describe('recipes/read-only · isolated transport integration', () => {
  let root: string
  const runtimes: HarnessRuntime[] = []
  let traces: string[]
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'harnevo-loop-')); traces = [] })
  afterEach(async () => { await Promise.all(runtimes.splice(0).map(runtime => runtime.dispose())); await rm(root, { recursive: true, force: true }) })
  async function runtime(transport: typeof fetch, extra: Partial<Parameters<typeof createReadonlyRuntime>[0]> = {}) {
    const instance = await createReadonlyRuntime({
      workspaceRoot: root, onTracePath: path => traces.push(path), thinking: 'enabled',
      model: { baseUrl: 'https://fixture.invalid/custom/v1', apiKey: fakeKey, modelId: 'fixture-model', reasoningEffort: 'high', fetch: transport },
      ...extra,
    })
    runtimes.push(instance)
    return instance
  }
  async function records(): Promise<LoopTraceRecord[]> {
    return (await readFile(traces[0]!, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as LoopTraceRecord)
  }

  it('completes a real file-tool round trip, preserves native reasoning state and writes redacted JSONL', async () => {
    await writeFile(join(root, 'README.md'), 'Harnevo fixture\nAPI_KEY="private-value-in-file"\n')
    const payloads: Array<Record<string, any>> = []
    const transport = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe('https://fixture.invalid/custom/v1/chat/completions')
      expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${fakeKey}`)
      payloads.push(JSON.parse(String(init?.body)))
      return payloads.length === 1 ? requestTool('README.md') : reply()
    })
    const app = await runtime(transport)
    const result = await app.run('读取 README')

    expect(result.stopReason).toBe('completed')
    expect(result.output).toBe('已根据 README 确认。')
    expect(transport).toHaveBeenCalledTimes(2)
    expect(payloads.every(payload => payload.reasoning_effort === 'high')).toBe(true)
    const messages = payloads[1]?.messages
    expect(messages.at(-2).reasoning_content).toBe('private-reasoning-fixture')
    expect(messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'read-1' })
    expect(messages.at(-1).content).toContain('Harnevo fixture')
    expect(messages.at(-1).content).not.toContain('private-value-in-file')
    const log = await readFile(traces[0]!, 'utf8')
    for (const sensitive of [fakeKey, 'fixture-model', 'private-reasoning-fixture', 'private-value-in-file']) expect(log).not.toContain(sensitive)
    const events = await records()
    expect(events.filter(event => event.type === 'tool_result')).toHaveLength(1)
    expect(events.at(-1)).toMatchObject({ type: 'round_finished', stopReason: 'completed' })
    expect(app.getStatus()).toBe('idle')
    await Promise.all([app.dispose(), app.dispose()])
    expect(app.getStatus()).toBe('disposed')
    expect((await app.run('after dispose')).stopReason).toBe('error')
  })

  it('omits reasoning_effort when explicitly disabling the currently verified gateway mode', async () => {
    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      expect(body).not.toHaveProperty('reasoning_effort')
      expect(body).not.toHaveProperty('thinking')
      return reply()
    })
    const app = await runtime(transport, { thinking: 'disabled' })
    expect((await app.run('hello')).stopReason).toBe('completed')
  })

  it.each(['.env', '../outside.md', 'runs/secret.md'])('denies unsafe read path %s', async path => {
    await writeFile(join(root, '.env'), 'API_KEY=never-send-this')
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(requestTool(path))
      .mockImplementationOnce(async (_url, init) => {
        const body = JSON.parse(String(init?.body))
        expect(body.messages.at(-1).content).toBe('path_denied')
        return reply('无法读取该路径。')
      })
    const app = await runtime(transport)
    expect((await app.run('read')).stopReason).toBe('completed')
    expect(await readFile(traces[0]!, 'utf8')).not.toContain('never-send-this')
  })

  it('denies symlinks escaping the workspace', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'harnevo-outside-'))
    try {
      await writeFile(join(outside, 'outside.md'), 'outside-private-data')
      await symlink(join(outside, 'outside.md'), join(root, 'link.md'))
      const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(requestTool('link.md')).mockImplementationOnce(async (_url, init) => {
        expect(JSON.parse(String(init?.body)).messages.at(-1).content).toBe('path_denied')
        return reply()
      })
      const app = await runtime(transport)
      expect((await app.run('read')).stopReason).toBe('completed')
      expect(await readFile(traces[0]!, 'utf8')).not.toContain('outside-private-data')
    } finally { await rm(outside, { recursive: true, force: true }) }
  })

  it('limits UTF-8 tool output while retaining a bounded raw observation in the trace', async () => {
    await writeFile(join(root, 'README.md'), '中文内容'.repeat(100))
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(requestTool('README.md')).mockImplementationOnce(async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      const observation = body.messages.at(-1).content as string
      expect(Buffer.byteLength(observation)).toBeLessThanOrEqual(32)
      expect(observation).toContain('truncated')
      expect(observation).not.toContain('\uFFFD')
      expect(body.messages.at(-1)).not.toHaveProperty('rawOutput')
      return reply()
    })
    const app = await runtime(transport, { budget: { maxToolOutputBytes: 32 } })
    expect((await app.run('read')).stopReason).toBe('completed')
    const tool = (await records()).find(event => event.type === 'tool_result')
    expect(tool?.result.rawOutput?.length).toBeGreaterThan(tool?.result.output.length ?? 0)
  })

  it('aborts active requests on dispose, rejects concurrent runs and does not record late responses', async () => {
    let resolveFetch!: (response: Response) => void
    let signal: AbortSignal | null | undefined
    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      signal = init?.signal
      return new Promise<Response>(resolve => { resolveFetch = resolve })
    })
    const app = await runtime(transport)
    const running = app.run('hello')
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1))
    expect((await app.run('concurrent')).stopReason).toBe('error')
    await app.dispose()
    expect((await running).stopReason).toBe('cancelled')
    expect(signal?.aborted).toBe(true)
    resolveFetch(reply('late'))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect((await records()).filter(event => event.type === 'model_response')).toHaveLength(0)
  })

  it('does not expose HTTP error bodies or retry failed generation', async () => {
    const transport = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ error: { message: fakeKey } }), { status: 401 }))
    const app = await runtime(transport)
    const result = await app.run('hello')
    expect(result.stopReason).toBe('error')
    expect(result.output).not.toContain(fakeKey)
    expect(transport).toHaveBeenCalledTimes(1)
    expect(await readFile(traces[0]!, 'utf8')).not.toContain(fakeKey)
  })
})
