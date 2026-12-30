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

  it('exposes read-only Eval Center endpoints for listing, detail, two-run version comparison, and Trial trace replay', async () => {
    const evalsRoot = join(root, 'runs', 'evals')
    const baseDir = join(evalsRoot, 'eval-v1-base', 'trials')
    const candDir = join(evalsRoot, 'eval-v2-cand', 'trials')
    await mkdir(baseDir, { recursive: true })
    await mkdir(candDir, { recursive: true })

    await writeFile(
      join(baseDir, '2026-12-24T10-00-00-000Z-trial-round-a1.jsonl'),
      [
        JSON.stringify({
          formatVersion: 1,
          roundId: 'trial-round-a1',
          seq: 1,
          at: '2026-12-24T10:00:00.000Z',
          type: 'round_started',
          input: '测试问题',
          modelId: '[REDACTED]',
        }),
        JSON.stringify({
          formatVersion: 1,
          roundId: 'trial-round-a1',
          seq: 2,
          at: '2026-12-24T10:00:01.000Z',
          type: 'round_finished',
          stopReason: 'completed',
          durationMs: 1000,
        }),
      ].join('\n') + '\n',
    )

    const baseSummary = {
      meta: {
        formatVersion: 1,
        runId: 'eval-v1-base',
        label: 'v1-basic',
        recipe: 'read-only',
        gitCommit: '111aaaa',
        trialsPerTask: 1,
        startedAt: '2026-12-24T10:00:00.000Z',
        finishedAt: '2026-12-24T10:00:10.000Z',
        durationMs: 10_000,
      },
      metrics: {
        taskCount: 1,
        totalTrials: 1,
        passAt1: 0,
        passAtK: 0,
        passPowerK: 0,
        averageScore: 0.4,
        medianDurationMs: 1000,
        p95DurationMs: 1000,
        totalTokens: 5000,
        stopReasons: { budget_exceeded: 1 },
      },
      tasks: [
        {
          taskId: 'ctx-task-1',
          version: 'v1',
          title: '紧预算任务',
          suite: 'capability',
          mode: 'read-only',
          tags: ['context'],
          trialCount: 1,
          passCount: 0,
          passRate: 0,
          passAt1: 0,
          passAtK: 0,
          passPowerK: 0,
          averageScore: 0.4,
          medianDurationMs: 1000,
          totalTokens: 5000,
          averageTokens: 5000,
          stopReasons: { budget_exceeded: 1 },
          trials: [
            {
              trialIndex: 1,
              passed: false,
              score: 0.4,
              stopReason: 'budget_exceeded',
              durationMs: 1000,
              stepCount: 2,
              toolCallCount: 1,
              roundId: 'trial-round-a1',
              traceFile: '2026-12-24T10-00-00-000Z-trial-round-a1.jsonl',
              graderResults: [],
            },
          ],
        },
      ],
    }

    const candSummary = {
      ...baseSummary,
      meta: {
        ...baseSummary.meta,
        runId: 'eval-v2-cand',
        label: 'v2-compact',
        gitCommit: '222bbbb',
        startedAt: '2026-12-24T11:00:00.000Z',
        finishedAt: '2026-12-24T11:00:08.000Z',
        durationMs: 8_000,
      },
      metrics: {
        ...baseSummary.metrics,
        passAt1: 1,
        passAtK: 1,
        passPowerK: 1,
        averageScore: 1,
        medianDurationMs: 700,
        p95DurationMs: 700,
        totalTokens: 2800,
        stopReasons: { completed: 1 },
      },
      tasks: [
        {
          ...baseSummary.tasks[0]!,
          passCount: 1,
          passRate: 1,
          passAt1: 1,
          passAtK: 1,
          passPowerK: 1,
          averageScore: 1,
          medianDurationMs: 700,
          totalTokens: 2800,
          averageTokens: 2800,
          stopReasons: { completed: 1 },
        },
      ],
    }

    await writeFile(join(evalsRoot, 'eval-v1-base', 'summary.json'), JSON.stringify(baseSummary))
    await writeFile(join(evalsRoot, 'eval-v2-cand', 'summary.json'), JSON.stringify(candSummary))

    const server = await startWorkbenchServer({ workspaceRoot: root, port: 0 })
    servers.push(server)

    const html = await (await fetch(`${server.url}/`)).text()
    expect(html).toContain('id="nav-eval-btn"')
    expect(html).toContain('评测中心')
    expect(html).toContain('id="eval-pane"')

    const state = await fetchJson<WorkbenchStateSnapshot>(`${server.url}/api/state`)
    expect(state.evalCount).toBe(2)

    const { evals } = await fetchJson<{ evals: Array<{ meta: { runId: string } }> }>(`${server.url}/api/evals`)
    expect(evals.map(e => e.meta.runId)).toEqual(['eval-v2-cand', 'eval-v1-base'])

    const detail = await fetchJson<{ meta: { label: string }; tasks: unknown[] }>(`${server.url}/api/evals/eval-v1-base`)
    expect(detail.meta.label).toBe('v1-basic')
    expect(detail.tasks).toHaveLength(1)

    const cmp = await fetchJson<{
      summary: { improved: number; regressed: number }
      metricsDelta: { passAt1: number; totalTokens: number }
    }>(`${server.url}/api/evals/compare?baseline=eval-v1-base&candidate=eval-v2-cand`)
    expect(cmp.summary.improved).toBe(1)
    expect(cmp.summary.regressed).toBe(0)
    expect(cmp.metricsDelta.passAt1).toBe(1)
    expect(cmp.metricsDelta.totalTokens).toBe(-2200)

    const trialTrace = await fetchJson<TraceRoundDetail>(
      `${server.url}/api/evals/eval-v1-base/trials/trial-round-a1/trace`,
    )
    expect(trialTrace.summary.roundId).toBe('trial-round-a1')
    expect(trialTrace.summary.stopReason).toBe('completed')
    expect(trialTrace.records).toHaveLength(2)

    // 参数缺失与路径穿越拦截
    expect((await fetch(`${server.url}/api/evals/compare`)).status).toBe(400)
    expect((await fetch(`${server.url}/api/evals/..%2F..%2Fetc`)).status).toBe(404)
  })

  it('supports runtime permission mode switching and interactive Web approval flow without restarting', async () => {
    let step = 0
    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      step += 1
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content?: string }> }
      if (step === 1) {
        return new Response(
          JSON.stringify({
            model: FAKE_MODEL,
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call-write-1',
                      type: 'function',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({ path: 'created.txt', content: 'approved-content\n' }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 30, completion_tokens: 15 },
          }),
        )
      }
      expect(body.messages.at(-1)?.content).toContain('wrote created.txt')
      return makeReply('已在用户审批后创建 created.txt。')
    })

    const server = await boot(transport)

    // 1. 初始默认 ask（暴露全部 7 个工具，写/执行需人工审批）
    const initial = await fetchJson<WorkbenchStateSnapshot>(`${server.url}/api/state`)
    expect(initial.permissionMode).toBe('ask')
    expect(initial.toolNames).toEqual(['read_file', 'list_dir', 'glob', 'grep', 'write_file', 'edit_file', 'bash'])

    // 2. 在线切换为 auto-edit 再切回 ask，确认均可即时切换
    const switchRes = await fetch(`${server.url}/api/permission`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Harnevo-Token': server.sessionToken,
      },
      body: JSON.stringify({ permissionMode: 'auto-edit' }),
    })
    expect(switchRes.status).toBe(200)
    expect((await fetchJson<WorkbenchStateSnapshot>(`${server.url}/api/state`)).permissionMode).toBe('auto-edit')

    const backToAsk = await fetch(`${server.url}/api/permission`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Harnevo-Token': server.sessionToken,
      },
      body: JSON.stringify({ permissionMode: 'ask' }),
    })
    expect(backToAsk.status).toBe(200)
    const afterSwitch = await fetchJson<WorkbenchStateSnapshot>(`${server.url}/api/state`)
    expect(afterSwitch.permissionMode).toBe('ask')
    expect(afterSwitch.toolNames).toContain('write_file')
    expect(afterSwitch.toolNames).toContain('bash')

    // 3. 发起写文件任务：挂起在 awaiting_approval，此时禁止切换权限（409）
    const { sessions } = await fetchJson<{ sessions: SessionSummary[] }>(`${server.url}/api/sessions`)
    const sessionId = sessions[0]!.id
    const runRes = await fetch(`${server.url}/api/sessions/${sessionId}/runs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Harnevo-Token': server.sessionToken,
      },
      body: JSON.stringify({ input: '创建 created.txt' }),
    })
    expect(runRes.status).toBe(202)

    let approvalId = ''
    await vi.waitFor(async () => {
      const state = await fetchJson<WorkbenchStateSnapshot>(`${server.url}/api/state`)
      expect(state.activeRun?.stage).toBe('awaiting_approval')
      expect(state.pendingApproval?.toolName).toBe('write_file')
      approvalId = state.pendingApproval!.id
    }, { timeout: 5_000 })

    const conflictSwitch = await fetch(`${server.url}/api/permission`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Harnevo-Token': server.sessionToken,
      },
      body: JSON.stringify({ permissionMode: 'full-auto' }),
    })
    expect(conflictSwitch.status).toBe(409)

    // 4. 提交 allow_session 审批裁决：工具放行执行、写入文件并记录会话授权
    const resolveRes = await fetch(`${server.url}/api/approvals/${approvalId}/resolve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Harnevo-Token': server.sessionToken,
      },
      body: JSON.stringify({ decision: 'allow_session' }),
    })
    expect(resolveRes.status).toBe(200)

    await waitForIdle(server)
    expect(await readFile(join(root, 'created.txt'), 'utf8')).toBe('approved-content\n')

    const afterRun = await fetchJson<WorkbenchStateSnapshot>(`${server.url}/api/state`)
    expect(afterRun.pendingApproval).toBeNull()
    expect(afterRun.sessionGrants).toEqual(['write_file'])

    // 5. 清空本会话授权
    const clearRes = await fetch(`${server.url}/api/permission/grants/clear`, {
      method: 'POST',
      headers: { 'X-Harnevo-Token': server.sessionToken },
      body: '{}',
    })
    expect(clearRes.status).toBe(200)
    const afterClear = await fetchJson<WorkbenchStateSnapshot>(`${server.url}/api/state`)
    expect(afterClear.sessionGrants).toEqual([])
  })

  it('persists sessions across restarts, guards interrupted write side effects on resume, and supports fork & delete', async () => {
    const seenPayloads: Array<{ messages: Array<{ role: string; content?: string }> }> = []
    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content?: string }> }
      seenPayloads.push(body)
      return makeReply(`回复第 ${seenPayloads.length} 次`)
    })

    // 1. 第一次启动：完成 2 轮问答并关闭服务（模拟重启）
    const server1 = await boot(transport)
    const { sessions: s1List } = await fetchJson<{ sessions: SessionSummary[] }>(`${server1.url}/api/sessions`)
    const origSessionId = s1List[0]!.id

    await fetch(`${server1.url}/api/sessions/${origSessionId}/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server1.sessionToken },
      body: JSON.stringify({ input: '第一轮记忆代号 ORBIT-7788' }),
    })
    await waitForIdle(server1)

    await fetch(`${server1.url}/api/sessions/${origSessionId}/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server1.sessionToken },
      body: JSON.stringify({ input: '第二轮补充' }),
    })
    await waitForIdle(server1)
    await server1.close()

    // 2. 人为注入一个带未结算 write_file 的崩溃遗留会话文件，验证重启恢复规则
    const crashRoundId = 'crash-round-write-99'
    await writeFile(
      join(root, 'runs', `2026-12-27T00-00-00Z-${crashRoundId}.jsonl`),
      [
        JSON.stringify({ formatVersion: 1, roundId: crashRoundId, seq: 1, at: '2026-12-27T00:00:00Z', type: 'round_started', input: '修改 app.ts', modelId: 'm' }),
        JSON.stringify({
          formatVersion: 1,
          roundId: crashRoundId,
          seq: 2,
          at: '2026-12-27T00:00:01Z',
          type: 'model_response',
          requestId: `${crashRoundId}/request-1`,
          response: {
            finishReason: 'tool_calls',
            message: { role: 'assistant', content: '', toolCalls: [{ id: 'cw1', name: 'write_file', arguments: { path: 'app.ts', content: 'x' } }] },
          },
        }),
      ].join('\n') + '\n',
    )
    await writeFile(
      join(root, 'runs', 'sessions', 'sess-crashed-write.json'),
      JSON.stringify({
        formatVersion: 1,
        id: 'sess-crashed-write',
        title: '崩溃测试会话',
        createdAt: '2026-12-27T00:00:00.000Z',
        updatedAt: '2026-12-27T00:00:01.000Z',
        turns: [
          {
            id: 'turn-crashed-1',
            sessionId: 'sess-crashed-write',
            input: '修改 app.ts',
            output: '',
            status: 'running',
            roundId: crashRoundId,
            includedInContext: false,
            startedAt: '2026-12-27T00:00:00.000Z',
          },
        ],
        contextMessages: [],
      }),
    )

    // 3. 第二次启动（同工作区）：历史会话完整还原 + 崩溃轮次自动标为 interrupted
    const server2 = await boot(transport)
    const state2 = await fetchJson<WorkbenchStateSnapshot>(`${server2.url}/api/state`)
    expect(state2.recoveredInterruptedTurns).toBe(1)

    const restoredDetail = await fetchJson<SessionDetail>(`${server2.url}/api/sessions/${origSessionId}`)
    expect(restoredDetail.turns).toHaveLength(2)
    expect(restoredDetail.contextTurnCount).toBe(2)

    // 跨重启第 3 轮追问：模型收到的 messages 必须包含重启前的第一轮记忆代号！
    await fetch(`${server2.url}/api/sessions/${origSessionId}/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server2.sessionToken },
      body: JSON.stringify({ input: '第三轮追问' }),
    })
    await waitForIdle(server2)
    expect(JSON.stringify(seenPayloads.at(-1)?.messages)).toContain('ORBIT-7788')

    // 4. 分叉（Fork）在第一轮截止：新会话仅保留 1 轮上下文，不污染原会话
    const forkRes = await fetch(`${server2.url}/api/sessions/${origSessionId}/fork`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server2.sessionToken },
      body: JSON.stringify({ upToTurnId: restoredDetail.turns[0]!.id }),
    })
    expect(forkRes.status).toBe(201)
    const forked = (await forkRes.json()) as SessionDetail
    expect(forked.turns).toHaveLength(1)
    expect(forked.contextTurnCount).toBe(1)
    expect(forked.forkedFrom?.sessionId).toBe(origSessionId)

    // 5. 未确认副作用直接调用 resume -> 强制 409；显式确认后 202 放行重试
    const blockedResume = await fetch(
      `${server2.url}/api/sessions/sess-crashed-write/turns/turn-crashed-1/resume`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server2.sessionToken },
        body: JSON.stringify({ confirmSideEffectsChecked: false }),
      },
    )
    expect(blockedResume.status).toBe(409)

    const confirmedResume = await fetch(
      `${server2.url}/api/sessions/sess-crashed-write/turns/turn-crashed-1/resume`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server2.sessionToken },
        body: JSON.stringify({ confirmSideEffectsChecked: true }),
      },
    )
    expect(confirmedResume.status).toBe(202)
    await waitForIdle(server2)

    // 6. 删除分叉会话后不可再访问
    const delRes = await fetch(`${server2.url}/api/sessions/${forked.id}`, {
      method: 'DELETE',
      headers: { 'X-Harnevo-Token': server2.sessionToken },
    })
    expect(delRes.status).toBe(200)
    expect((await fetch(`${server2.url}/api/sessions/${forked.id}`)).status).toBe(404)
  })

  it('switches projects cleanly via HTTP API with strict session/trace/file isolation and mandatory permission reset to ask', async () => {
    const projectA = await mkdtemp(join(tmpdir(), 'harnevo-web-proj-a-'))
    const projectB = await mkdtemp(join(tmpdir(), 'harnevo-web-proj-b-'))
    const fakeHome = await mkdtemp(join(tmpdir(), 'harnevo-web-home-'))
    try {
      await writeFile(join(projectA, 'only-in-a.txt'), 'SECRET_FROM_PROJECT_A\n')
      await writeFile(join(projectB, 'only-in-b.txt'), 'HELLO_FROM_PROJECT_B\n')
      // 在启动工作区 A 下放置 1 条评测记录，验证切到外部项目 B 后评测中心依然可见（不归零）
      const evalsDirA = join(projectA, 'runs', 'evals', 'eval-proj-a-01')
      await mkdir(evalsDirA, { recursive: true })
      await writeFile(
        join(evalsDirA, 'summary.json'),
        JSON.stringify({
          meta: {
            formatVersion: 1,
            runId: 'eval-proj-a-01',
            label: 'harnevo-baseline',
            recipe: 'unified',
            trialsPerTask: 1,
            startedAt: '2026-12-28T00:00:00.000Z',
            finishedAt: '2026-12-28T00:00:05.000Z',
            durationMs: 5_000,
          },
          metrics: {
            taskCount: 1,
            totalTrials: 1,
            passAt1: 1,
            passAtK: 1,
            passPowerK: 1,
            averageScore: 1,
            medianDurationMs: 500,
            p95DurationMs: 500,
            totalTokens: 1000,
            stopReasons: { completed: 1 },
          },
          tasks: [],
        }),
      )

      let step = 0
      const transport = vi.fn<typeof fetch>(async (_url, init) => {
        step += 1
        const body = JSON.parse(String(init?.body)) as Record<string, any>
        const userText = String(body.messages.find((m: { role: string }) => m.role === 'user')?.content ?? '')
        if (userText.includes('read-a') && step === 1) {
          return makeToolCall('only-in-a.txt')
        }
        if (userText.includes('read-b') && step === 3) {
          return makeToolCall('only-in-b.txt')
        }
        return makeReply(`done:${body.messages.at(-1)?.content ?? ''}`)
      })

      const server = await startWorkbenchServer({
        workspaceRoot: projectA,
        homeDir: fakeHome,
        projectRegistryFilePath: join(fakeHome, '.harnevo', 'projects.json'),
        permissionMode: 'full-auto',
        pickDirectory: async () => ({ status: 'selected', path: projectB }),
        recipeOptions: {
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

      // 1. 在项目 A（full-auto）下跑一轮，生成 A 专属会话与轨迹
      const stateA = await fetchJson<WorkbenchStateSnapshot>(`${server.url}/api/state`)
      expect(stateA.permissionMode).toBe('full-auto')
      const sessA = (await fetchJson<{ sessions: SessionSummary[] }>(`${server.url}/api/sessions`)).sessions[0]!
      const runA = await fetch(`${server.url}/api/sessions/${sessA.id}/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server.sessionToken },
        body: JSON.stringify({ input: 'read-a' }),
      })
      expect(runA.status).toBe(202)
      await waitForIdle(server)

      // 2. 禁止切换到高危系统根目录 `/`（403）
      const badSwitch = await fetch(`${server.url}/api/projects/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server.sessionToken },
        body: JSON.stringify({ path: '/' }),
      })
      expect(badSwitch.status).toBe(403)

      // 3. 原生目录选择接口与内置目录浏览接口可用
      const picked = await fetch(`${server.url}/api/projects/pick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server.sessionToken },
        body: '{}',
      })
      expect(picked.status).toBe(200)
      const pickedJson = (await picked.json()) as { status: string; path?: string }
      expect(pickedJson.path).toBe(projectB)

      const browsed = await fetch(`${server.url}/api/fs/browse?path=${encodeURIComponent(projectB)}`)
      expect(browsed.status).toBe(200)

      // 4. 切换到项目 B：权限必须强制回落为 ask，且 A 的会话与轨迹绝不泄漏到 B
      const switchToB = await fetch(`${server.url}/api/projects/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server.sessionToken },
        body: JSON.stringify({ path: projectB }),
      })
      expect(switchToB.status).toBe(200)
      const switchedBody = (await switchToB.json()) as {
        project: { id: string }
        state: WorkbenchStateSnapshot
      }
      expect(switchedBody.state.permissionMode).toBe('ask')
      expect(switchedBody.state.projectStorageMode).toBe('isolated')
      // 评测中心固定指向 Harnevo 启动仓库的 runs/evals/，切到外部项目时仍可见历史评测记录
      expect(switchedBody.state.evalCount).toBe(1)
      const evalsInB = await fetchJson<{ evals: Array<{ meta: { runId: string } }> }>(`${server.url}/api/evals`)
      expect(evalsInB.evals.map(e => e.meta.runId)).toEqual(['eval-proj-a-01'])

      const sessionsInB = (await fetchJson<{ sessions: SessionSummary[] }>(`${server.url}/api/sessions`)).sessions
      expect(sessionsInB.some(s => s.id === sessA.id)).toBe(false)
      const tracesInB = (await fetchJson<{ traces: unknown[] }>(`${server.url}/api/traces`)).traces
      expect(tracesInB).toHaveLength(0)

      // 在项目 B 中能正常读取 only-in-b.txt
      const sessB = sessionsInB[0]!
      const runB = await fetch(`${server.url}/api/sessions/${sessB.id}/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server.sessionToken },
        body: JSON.stringify({ input: 'read-b' }),
      })
      expect(runB.status).toBe(202)
      await waitForIdle(server)
      const detailB = await fetchJson<SessionDetail>(`${server.url}/api/sessions/${sessB.id}`)
      expect(detailB.turns[0]?.output).toContain('HELLO_FROM_PROJECT_B')

      // 5. 不能移除当前活跃项目（409），但切回项目 A 后可以移除项目 B 的注册记录，且项目 A 的历史会话完好恢复
      const delActive = await fetch(`${server.url}/api/projects/${switchedBody.project.id}`, {
        method: 'DELETE',
        headers: { 'X-Harnevo-Token': server.sessionToken },
      })
      expect(delActive.status).toBe(409)

      const switchBackA = await fetch(`${server.url}/api/projects/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server.sessionToken },
        body: JSON.stringify({ path: projectA }),
      })
      expect(switchBackA.status).toBe(200)
      const sessionsBackA = (await fetchJson<{ sessions: SessionSummary[] }>(`${server.url}/api/sessions`)).sessions
      expect(sessionsBackA.some(s => s.id === sessA.id)).toBe(true)

      const delB = await fetch(`${server.url}/api/projects/${switchedBody.project.id}`, {
        method: 'DELETE',
        headers: { 'X-Harnevo-Token': server.sessionToken },
      })
      expect(delB.status).toBe(200)
    } finally {
      await rm(projectA, { recursive: true, force: true })
      await rm(projectB, { recursive: true, force: true })
      await rm(fakeHome, { recursive: true, force: true })
    }
  })

  it('exposes whitebox memory APIs with token auth, consolidation, provenance episode lookup, mode switching, slot deletion, and clear', async () => {
    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> }
      const sys = body.messages[0]?.content ?? ''
      const userMsg = body.messages.at(-1)?.content ?? ''
      if (sys.includes('异步心智状态巩固器')) {
        const epMatch = userMsg.match(/\[([^\s|\]]+)\s*\|/)
        const epId = epMatch?.[1] ?? 'unknown'
        return makeReply(
          JSON.stringify({
            operations: [
              {
                op: 'add',
                dimension: 'shared.project_rules',
                content: '所有生产 SQL 变更必须使用 gh-ost 并附带回滚脚本',
                scope: '线上变更',
                status: 'active',
                epistemic: 'observed',
                source_episode_ids: [epId],
              },
            ],
          }),
        )
      }
      return makeReply('已记录团队 DDL 变更红线。')
    })

    const server = await startWorkbenchServer({
      workspaceRoot: root,
      port: 0,
      memoryMode: 'auto',
      recipeOptions: {
        memory: { mode: 'auto', autoConsolidateEveryTurns: 0 },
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

    // 1. 首页 HTML 保留 CHK-001 既有菜单，同时包含长期记忆导航、顶栏选择器与记忆面板
    const html = await (await fetch(`${server.url}/`)).text()
    expect(html).toContain('id="nav-chat-btn"')
    expect(html).toContain('id="nav-eval-btn"')
    expect(html).toContain('id="nav-memory-btn"')
    expect(html).toContain('id="memory-select"')
    expect(html).toContain('id="memory-pane"')

    // 2. 写接口严格校验 X-Harnevo-Token（无凭据返 403）与参数合法性（非法模式返 400）
    expect((await fetch(`${server.url}/api/memory/mode`, { method: 'POST', body: '{"mode":"mind"}' })).status).toBe(403)
    expect((await fetch(`${server.url}/api/memory/consolidate`, { method: 'POST', body: '{}' })).status).toBe(403)
    expect((await fetch(`${server.url}/api/memory/clear`, { method: 'POST', body: '{}' })).status).toBe(403)
    expect((await fetch(`${server.url}/api/memory/slots/s1`, { method: 'DELETE' })).status).toBe(403)

    const badMode = await fetch(`${server.url}/api/memory/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server.sessionToken },
      body: JSON.stringify({ mode: 'invalid-mode' }),
    })
    expect(badMode.status).toBe(400)

    // 3. 跑完第 1 轮对话后，GET /api/memory 应显示 2 条待巩固情节
    const { sessions } = await fetchJson<{ sessions: SessionSummary[] }>(`${server.url}/api/sessions`)
    const sid = sessions[0]!.id
    const run1 = await fetch(`${server.url}/api/sessions/${sid}/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server.sessionToken },
      body: JSON.stringify({ input: '以后生产 SQL 变更一律走 gh-ost 且带回滚脚本，密钥 ' + FAKE_KEY }),
    })
    expect(run1.status).toBe(202)
    await waitForIdle(server)

    const beforeConsol = await fetchJson<{
      snapshot: { mode: string; episodeCount: number; pendingEpisodeCount: number; activeSlotCount: number }
    }>(`${server.url}/api/memory`)
    expect(beforeConsol.snapshot.mode).toBe('auto')
    expect(beforeConsol.snapshot.episodeCount).toBe(2)
    expect(beforeConsol.snapshot.pendingEpisodeCount).toBe(2)
    expect(beforeConsol.snapshot.activeSlotCount).toBe(0)

    // 4. 手动触发 POST /api/memory/consolidate 巩固出 s1，并检验溯源原始对话脱敏反查
    const consolResp = await fetch(`${server.url}/api/memory/consolidate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server.sessionToken },
      body: JSON.stringify({}),
    })
    expect(consolResp.status).toBe(200)
    const consolData = (await consolResp.json()) as {
      ok: boolean
      snapshot: { activeSlotCount: number; pendingEpisodeCount: number; entries: Array<{ id: string; sourceEpisodeIds: string[] }> }
    }
    expect(consolData.ok).toBe(true)
    expect(consolData.snapshot.activeSlotCount).toBe(1)
    expect(consolData.snapshot.pendingEpisodeCount).toBe(0)
    const srcIds = consolData.snapshot.entries[0]!.sourceEpisodeIds
    expect(srcIds.length).toBeGreaterThan(0)

    const epRes = await fetch(`${server.url}/api/memory/episodes?ids=${encodeURIComponent(srcIds.join(','))}`)
    expect(epRes.status).toBe(200)
    const epRaw = await epRes.text()
    expect(epRaw).not.toContain(FAKE_KEY)
    const epJson = JSON.parse(epRaw) as { episodes: Array<{ id: string; content: string }> }
    expect(epJson.episodes).toHaveLength(1)
    expect(epJson.episodes[0]?.content).toContain('gh-ost')

    // 5. 跑第 2 轮对话触发快路径在线召回，GET /api/state 应返回 lastMemoryRecall
    const run2 = await fetch(`${server.url}/api/sessions/${sid}/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server.sessionToken },
      body: JSON.stringify({ input: '帮我写订单表新增索引的迁移 SQL' }),
    })
    expect(run2.status).toBe(202)
    await waitForIdle(server)

    const stateAfter2 = await fetchJson<WorkbenchStateSnapshot>(`${server.url}/api/state`)
    expect(stateAfter2.memoryMode).toBe('auto')
    expect(stateAfter2.memorySlotCount).toBe(1)
    expect(stateAfter2.lastMemoryRecall?.route).toBe('fast')
    expect(stateAfter2.lastMemoryRecall?.selectedSlotIds).toContain('s1')

    // 6. 切换模式、删除单条槽位（含 404 检查）与清空记忆
    const modeRes = await fetch(`${server.url}/api/memory/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server.sessionToken },
      body: JSON.stringify({ mode: 'mind' }),
    })
    expect(modeRes.status).toBe(200)
    expect((await fetchJson<WorkbenchStateSnapshot>(`${server.url}/api/state`)).memoryMode).toBe('mind')

    const delMissing = await fetch(`${server.url}/api/memory/slots/s999`, {
      method: 'DELETE',
      headers: { 'X-Harnevo-Token': server.sessionToken },
    })
    expect(delMissing.status).toBe(404)

    const delOk = await fetch(`${server.url}/api/memory/slots/s1`, {
      method: 'DELETE',
      headers: { 'X-Harnevo-Token': server.sessionToken },
    })
    expect(delOk.status).toBe(200)
    expect((await fetchJson<WorkbenchStateSnapshot>(`${server.url}/api/state`)).memorySlotCount).toBe(0)

    const clearRes = await fetch(`${server.url}/api/memory/clear`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Harnevo-Token': server.sessionToken },
      body: JSON.stringify({}),
    })
    expect(clearRes.status).toBe(200)
    const afterClear = await fetchJson<{ snapshot: { episodeCount: number; totalSlotCount: number } }>(
      `${server.url}/api/memory`,
    )
    expect(afterClear.snapshot.episodeCount).toBe(0)
    expect(afterClear.snapshot.totalSlotCount).toBe(0)
  })
})
