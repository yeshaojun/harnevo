/**
 * 本地 Web 聊天与轨迹工作台行为测试（全隔离 HTTP 替身，绝不访问本机 .env 或真实付费模型）。
 */

import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  listDiskTraces,
  renderSafeMarkdown,
  startWorkbenchServer,
  workbenchClientScript,
  type SessionDetail,
  type SessionSummary,
  type TraceRoundDetail,
  type WorkbenchServer,
  type WorkbenchStateSnapshot,
} from './index.js'

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  return (await res.json()) as T
}

const FAKE_KEY = 'sk-workbench-secret-key-999'
const FAKE_MODEL = 'private-fixture-model-x'
const FAKE_BASE_URL = 'https://private-gateway.invalid/v1'
const FAKE_REASONING = 'top-secret-internal-chain-of-thought'

const makeReply = (content: string) =>
  new Response(
    JSON.stringify({
      model: FAKE_MODEL,
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 32, completion_tokens: 18 },
    }),
  )

const makeToolCall = (path: string) =>
  new Response(
    JSON.stringify({
      model: FAKE_MODEL,
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: null,
            reasoning_content: FAKE_REASONING,
            tool_calls: [
              { id: 'call-read-1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path }) } },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 24, completion_tokens: 16 },
    }),
  )

describe('web/ui · syntax & markdown security', () => {
  it('compiles browser client script cleanly without syntax errors', () => {
    expect(() => new vm.Script(workbenchClientScript)).not.toThrow()
  })

  it('escapes raw HTML and blocks unsafe URI schemes in markdown rendering', () => {
    const malicious = [
      '# Title <script>alert(1)</script>',
      '<img src=x onerror=alert(2)>',
      '[click me](javascript:alert(3))',
      '[safe](https://example.com/docs)',
      '```ts',
      'const x = "<b>raw</b>"',
      '```',
    ].join('\n')

    const html = renderSafeMarkdown(malicious)
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('href="javascript:')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&lt;img src=x onerror=alert(2)&gt;')
    expect(html).toContain('href="https://example.com/docs"')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).toContain('&lt;b&gt;raw&lt;/b&gt;')
  })
})

describe('web/server · end-to-end chat, trace, redaction & security contracts', () => {
  let root: string
  const servers: WorkbenchServer[] = []

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'harnevo-web-'))
    await writeFile(join(root, 'README.md'), 'Harnevo Web Test\nAPI_KEY="file-secret-value"\n')
  })

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(s => s.close()))
    await rm(root, { recursive: true, force: true })
  })

  async function boot(transport: typeof fetch) {
    const server = await startWorkbenchServer({
      workspaceRoot: root,
      port: 0,
      recipeOptions: {
        thinking: 'enabled',
        model: {
          baseUrl: FAKE_BASE_URL,
          apiKey: FAKE_KEY,
          modelId: FAKE_MODEL,
          reasoningEffort: 'high',
          fetch: transport,
        },
      },
    })
    servers.push(server)
    return server
  }

  async function waitForIdle(server: WorkbenchServer): Promise<void> {
    await vi.waitFor(
      async () => {
        const state = await fetchJson<WorkbenchStateSnapshot>(`${server.url}/api/state`)
        expect(state.activeRun).toBeNull()
      },
      { timeout: 5_000 },
    )
  }

  it('rejects non-loopback host binding and unauthorized or cross-origin write requests', async () => {
    await expect(startWorkbenchServer({ workspaceRoot: root, host: '0.0.0.0' })).rejects.toThrow('回环地址')

    const server = await boot(vi.fn<typeof fetch>(async () => makeReply('ok')))

    // 缺少 token 被拒
    const noToken = await fetch(`${server.url}/api/sessions`, { method: 'POST', body: '{}' })
    expect(noToken.status).toBe(403)

    // 跨源 Origin 被拒
    const badOrigin = await fetch(`${server.url}/api/sessions`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        'X-Harnevo-Token': server.sessionToken,
      },
      body: '{}',
    })
    expect(badOrigin.status).toBe(403)
  })

  it('runs a full read_file loop via HTTP/SSE, redacts secrets/reasoning everywhere, and supports multi-turn follow-up', async () => {
    const payloads: Array<{ messages: Array<{ role: string; content?: string }> }> = []
    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      payloads.push(body)
      if (payloads.length === 1) return makeToolCall('README.md')
      if (payloads.length === 2) return makeReply('Harnevo 是一个从零构建的实验性 Agent Harness。')
      return makeReply('承接上一轮，它还支持白盒轨迹可视化。')
    })

    const server = await boot(transport)

    // 1. 首页 HTML 不包含任何密钥、私有网关或私有模型名
    const html = await (await fetch(`${server.url}/`)).text()
    for (const secret of [FAKE_KEY, FAKE_BASE_URL, FAKE_MODEL, FAKE_REASONING]) {
      expect(html).not.toContain(secret)
    }

    // 2. 获取初始会话并提交第一问
    const { sessions } = await fetchJson<{ sessions: SessionSummary[] }>(`${server.url}/api/sessions`)
    expect(sessions).toHaveLength(1)
    const sessionId = sessions[0]!.id

    const submit1 = await fetch(`${server.url}/api/sessions/${sessionId}/runs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Harnevo-Token': server.sessionToken,
      },
      body: JSON.stringify({ input: '请读取 README.md 并介绍 Harnevo' }),
    })
    expect(submit1.status).toBe(202)
    await waitForIdle(server)

    // 3. 检查会话结果与轨迹脱敏
    const sessionAfter1 = await fetchJson<SessionDetail>(`${server.url}/api/sessions/${sessionId}`)
    expect(sessionAfter1.turns).toHaveLength(1)
    expect(sessionAfter1.turns[0]).toMatchObject({
      status: 'completed',
      stopReason: 'completed',
      includedInContext: true,
    })
    const roundId = sessionAfter1.turns[0]!.roundId!
    expect(roundId).toBeTruthy()

    const traceResp = await fetch(`${server.url}/api/traces/${roundId}`)
    expect(traceResp.status).toBe(200)
    const traceRaw = await traceResp.text()
    for (const secret of [FAKE_KEY, FAKE_BASE_URL, FAKE_MODEL, FAKE_REASONING, 'file-secret-value']) {
      expect(traceRaw).not.toContain(secret)
    }
    const traceDetail = JSON.parse(traceRaw)
    expect(traceDetail.summary.stepCount).toBe(2)
    expect(traceDetail.summary.toolCallCount).toBe(1)
    expect(traceDetail.summary.incomplete).toBe(false)

    // 验证磁盘 JSONL 与 HTTP 轨迹一致
    const diskList = await listDiskTraces(join(root, 'runs'))
    expect(diskList.some(item => item.roundId === roundId)).toBe(true)

    // 4. 同会话连续追问（验证 2A）：第二轮入模消息必须包含第一轮已完成问答
    const submit2 = await fetch(`${server.url}/api/sessions/${sessionId}/runs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Harnevo-Token': server.sessionToken,
      },
      body: JSON.stringify({ input: '它还有什么特点？' }),
    })
    expect(submit2.status).toBe(202)
    await waitForIdle(server)

    expect(payloads).toHaveLength(3)
    const secondTurnMessages = payloads[2]!.messages
    expect(secondTurnMessages.some(m => m.role === 'user' && m.content?.includes('请读取 README.md'))).toBe(true)
    expect(secondTurnMessages.some(m => m.role === 'assistant' && m.content?.includes('实验性 Agent Harness'))).toBe(true)
    expect(secondTurnMessages.at(-1)?.content).toBe('它还有什么特点？')

    // 5. SSE 按 lastEventId=0 补发历史脱敏事件，且绝不重新触发模型调用
    const sseController = new AbortController()
    const sseRes = await fetch(`${server.url}/api/events?lastEventId=0`, { signal: sseController.signal })
    const reader = sseRes.body!.getReader()
    let sseChunk = ''
    while (!sseChunk.includes('"type":"run_finished"')) {
      const { value, done } = await reader.read()
      if (done) break
      sseChunk += new TextDecoder().decode(value)
    }
    sseController.abort()
    for (const secret of [FAKE_KEY, FAKE_BASE_URL, FAKE_MODEL, FAKE_REASONING, 'file-secret-value']) {
      expect(sseChunk).not.toContain(secret)
    }
    expect(transport).toHaveBeenCalledTimes(3)
  })

  it('enforces single-run lock, stops active run cleanly, and excludes cancelled turns from follow-up context', async () => {
    let callIndex = 0
    let seenAbortSignal: AbortSignal | null | undefined
    const payloads: Array<{ messages: Array<{ role: string; content?: string }> }> = []

    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      callIndex += 1
      payloads.push(JSON.parse(String(init?.body)))
      if (callIndex === 1) {
        seenAbortSignal = init?.signal
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
        })
      }
      return makeReply('第二次独立回答成功。')
    })

    const server = await boot(transport)
    const { sessions } = await fetchJson<{ sessions: SessionSummary[] }>(`${server.url}/api/sessions`)
    const sessionId = sessions[0]!.id

    // 发起第 1 次会被挂起的运行
    const startRes = await fetch(`${server.url}/api/sessions/${sessionId}/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server.sessionToken },
      body: JSON.stringify({ input: '被取消的问题' }),
    })
    expect(startRes.status).toBe(202)
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1))

    // 并发提交必须被 409 拦截
    const conflictRes = await fetch(`${server.url}/api/sessions/${sessionId}/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server.sessionToken },
      body: JSON.stringify({ input: '并发提交' }),
    })
    expect(conflictRes.status).toBe(409)

    // 停止运行
    const stopRes = await fetch(`${server.url}/api/runs/stop`, {
      method: 'POST',
      headers: { 'X-Harnevo-Token': server.sessionToken },
    })
    expect(stopRes.status).toBe(200)
    await waitForIdle(server)
    expect(seenAbortSignal?.aborted).toBe(true)

    const sessionAfterStop = await fetchJson<SessionDetail>(`${server.url}/api/sessions/${sessionId}`)
    expect(sessionAfterStop.turns[0]).toMatchObject({
      status: 'stopped',
      stopReason: 'cancelled',
      includedInContext: false,
    })

    // 继续在同一会话提问：被取消的那轮绝不能进入后续上下文
    const nextRes = await fetch(`${server.url}/api/sessions/${sessionId}/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server.sessionToken },
      body: JSON.stringify({ input: '正常问题' }),
    })
    expect(nextRes.status).toBe(202)
    await waitForIdle(server)

    expect(payloads[1]!.messages.some(m => m.content?.includes('被取消的问题'))).toBe(false)
    expect(payloads[1]!.messages.at(-1)?.content).toBe('正常问题')
  })

  it('marks truncated or unfinished disk JSONL logs as incomplete without crashing and boots gracefully when .env is missing', async () => {
    const runsDir = join(root, 'runs')
    await mkdir(runsDir, { recursive: true })
    await writeFile(
      join(runsDir, '2026-12-23T01-00-00-000Z-unfinished-round-1.jsonl'),
      [
        JSON.stringify({
          formatVersion: 1,
          roundId: 'unfinished-round-1',
          seq: 1,
          at: '2026-12-23T01:00:00.000Z',
          type: 'round_started',
          input: '中途断开的运行',
          modelId: '[REDACTED]',
        }),
        '{"broken_truncated_json":',
      ].join('\n'),
    )

    // 故意不传 recipeOptions.model 且工作区无 .env：服务仍可启动供浏览历史轨迹，并明确报告 runtimeReady=false
    const server = await startWorkbenchServer({ workspaceRoot: root, port: 0 })
    servers.push(server)

    const state = await fetchJson<WorkbenchStateSnapshot>(`${server.url}/api/state`)
    expect(state.runtimeReady).toBe(false)
    expect(state.runtimeError).toBeTruthy()
    expect(state.traceCount).toBe(1)

    const trace = await fetchJson<TraceRoundDetail>(`${server.url}/api/traces/unfinished-round-1`)
    expect(trace.summary.incomplete).toBe(true)
    expect(trace.summary.malformedLines).toBe(1)
    expect(trace.records).toHaveLength(1)

    // 确认该文件未被修改（纯只读）
    const raw = await readFile(join(runsDir, '2026-12-23T01-00-00-000Z-unfinished-round-1.jsonl'), 'utf8')
    expect(raw).toContain('broken_truncated_json')
  })
})
