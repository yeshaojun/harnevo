/**
 * 统一运行时 Recipe（recipes/unified）行为测试：
 * 验证单实例动态切换四档权限模式、read-only 隐藏与兜底拦截、ask 人工审批（批准/拒绝/会话放行）、
 * auto-edit 自动写但拦命令、full-auto 保留高危拦截底线，以及运行中禁止切换权限。
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest } from '../../plugins/permission/index.js'
import { createUnifiedRuntime, type UnifiedRuntime } from './index.js'

const FAKE_KEY = 'sk-unified-fixture-secret'

function toolCallResponse(id: string, name: string, args: Record<string, unknown>) {
  return new Response(
    JSON.stringify({
      model: 'fixture-unified-model',
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
          },
        },
      ],
      usage: { prompt_tokens: 40, completion_tokens: 20 },
    }),
  )
}

function finalReply(content: string) {
  return new Response(
    JSON.stringify({
      model: 'fixture-unified-model',
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 50, completion_tokens: 25 },
    }),
  )
}

describe('recipes/unified · single runtime with dynamic permission modes', () => {
  let root: string
  const runtimes: UnifiedRuntime[] = []

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'harnevo-unified-'))
    await writeFile(join(root, 'note.txt'), 'original\n')
  })

  afterEach(async () => {
    await Promise.all(runtimes.splice(0).map(r => r.dispose()))
    await rm(root, { recursive: true, force: true })
  })

  it('switches permission modes dynamically on one runtime instance and enforces ask, auto-edit, and full-auto', async () => {
    const approvals: ApprovalRequest[] = []
    let transportHandler: (url: string, body: Record<string, any>) => Response = () => finalReply('ok')

    const transport = vi.fn<typeof fetch>(async (url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, any>
      return transportHandler(String(url), body)
    })

    const app = await createUnifiedRuntime({
      workspaceRoot: root,
      model: {
        baseUrl: 'https://fixture.invalid/v1',
        apiKey: FAKE_KEY,
        modelId: 'fixture-unified-model',
        reasoningEffort: 'high',
        fetch: transport,
      },
      approvalHandler: async (req) => {
        approvals.push(req)
        if (req.toolName === 'write_file' && req.mode === 'ask') {
          return { decision: 'deny', reason: '测试拒绝写入' }
        }
        return { decision: 'allow_once' }
      },
    })
    runtimes.push(app)

    // 1. 默认 ask：7 个工具暴露，写文件触发审批且被拒绝
    expect(app.permissionMode).toBe('ask')
    expect(app.toolNames).toEqual(['read_file', 'list_dir', 'glob', 'grep', 'write_file', 'edit_file', 'bash'])

    let step = 0
    transportHandler = (_url, body) => {
      step += 1
      if (step === 1) return toolCallResponse('ask-write', 'write_file', { path: 'note.txt', content: 'attempt' })
      expect(body.messages.at(-1).content).toContain('permission_denied[user_denied]')
      return finalReply('用户已拒绝写入 note.txt。')
    }
    const askRes = await app.run('写入 note.txt')
    expect(askRes.stopReason).toBe('completed')
    expect(approvals).toHaveLength(1)
    expect(approvals[0]?.toolName).toBe('write_file')
    expect(await readFile(join(root, 'note.txt'), 'utf8')).toBe('original\n')

    // 2. 切换到 auto-edit：写文件自动放行不弹窗，bash 触发审批
    app.setPermissionMode('auto-edit')
    step = 0
    transportHandler = (_url, body) => {
      step += 1
      if (step === 1) return toolCallResponse('ae-write', 'write_file', { path: 'note.txt', content: 'updated\n' })
      if (step === 2) {
        expect(body.messages.at(-1).content).toContain('wrote note.txt')
        return toolCallResponse('ae-bash', 'bash', { command: 'echo verified' })
      }
      expect(body.messages.at(-1).content).toContain('verified')
      return finalReply('已自动更新 note.txt 并在审批后执行验证命令。')
    }
    const aeRes = await app.run('更新并验证 note.txt')
    expect(aeRes.stopReason).toBe('completed')
    expect(await readFile(join(root, 'note.txt'), 'utf8')).toBe('updated\n')
    expect(approvals).toHaveLength(2)
    expect(approvals[1]?.toolName).toBe('bash')

    // 3. 切换到 full-auto：安全命令自动放行，高危命令依然被底线阻断
    app.setPermissionMode('full-auto')
    step = 0
    transportHandler = (_url, body) => {
      step += 1
      if (step === 1) return toolCallResponse('fa-danger', 'bash', { command: 'sudo rm -rf /' })
      if (step === 2) {
        expect(body.messages.at(-1).content).toContain('command_blocked[privilege_escalation]')
        return toolCallResponse('fa-safe', 'bash', { command: 'echo safe-ok' })
      }
      expect(body.messages.at(-1).content).toContain('safe-ok')
      return finalReply('高危命令已拦截，安全命令已通过。')
    }
    const faRes = await app.run('运行命令')
    expect(faRes.stopReason).toBe('completed')
    expect(approvals).toHaveLength(2)
  })

  it('rejects permission mode changes while a run is actively executing', async () => {
    let releaseModel!: () => void
    const modelEntered = new Promise<void>(resolveEntered => {
      // resolved inside transport
      void resolveEntered
    })
    let markEntered!: () => void
    const entered = new Promise<void>(r => { markEntered = r })

    const transport = vi.fn<typeof fetch>(async () => {
      markEntered()
      await new Promise<void>(r => { releaseModel = r })
      return finalReply('done')
    })
    void modelEntered

    const app = await createUnifiedRuntime({
      workspaceRoot: root,
      permissionMode: 'ask',
      model: {
        baseUrl: 'https://fixture.invalid/v1',
        apiKey: FAKE_KEY,
        modelId: 'fixture-unified-model',
        reasoningEffort: 'high',
        fetch: transport,
      },
    })
    runtimes.push(app)

    const running = app.run('hello')
    await entered
    expect(() => app.setPermissionMode('full-auto')).toThrow('cannot_change_permission_while_running')
    releaseModel()
    expect((await running).stopReason).toBe('completed')
    app.setPermissionMode('full-auto')
    expect(app.permissionMode).toBe('full-auto')
  })

  it('automatically retries 429 rate-limit responses and offloads oversized tool output with deferred read_artifact activation', async () => {
    let httpAttempts = 0
    let seenArtifactId = ''

    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      httpAttempts += 1
      const body = JSON.parse(String(init?.body)) as Record<string, any>
      if (httpAttempts === 1) {
        return new Response('{"error":{"message":"rate limit"}}', {
          status: 429,
          headers: { 'Retry-After': '0' },
        })
      }
      if (httpAttempts === 2) {
        // 首次正常返回：调用 bash 产生超过 2048B 的大输出
        expect(body.tools.map((t: { function: { name: string } }) => t.function.name)).not.toContain('read_artifact')
        return toolCallResponse(
          'big-bash',
          'bash',
          {
            command:
              'node -e "console.log(\'HEAD_MARKER_1\'); for (let i=0;i<220;i++) console.log(\'MID_LINE_\'+i+\' \'+\'z\'.repeat(30)); console.log(\'NEEDLE_SECRET_LINE\'); console.log(\'TAIL_MARKER_999\');"',
          },
        )
      }
      if (httpAttempts === 3) {
        const lastToolMsg = String(body.messages.at(-1).content)
        expect(lastToolMsg).toContain('HEAD_MARKER_1')
        expect(lastToolMsg).toContain('TAIL_MARKER_999')
        const match = lastToolMsg.match(/artifactId="([a-z0-9_-]+)"/)
        expect(match?.[1]).toBeTruthy()
        seenArtifactId = match![1]!
        // 触发卸载后，read_artifact 已自动激活进入模型 tools 列表
        expect(body.tools.map((t: { function: { name: string } }) => t.function.name)).toContain('read_artifact')
        return toolCallResponse('read-art', 'read_artifact', { artifactId: seenArtifactId, query: 'NEEDLE_SECRET_LINE' })
      }
      const artResult = String(body.messages.at(-1).content)
      expect(artResult).toContain('NEEDLE_SECRET_LINE')
      return finalReply('已自动重试 429 并通过 read_artifact 精准检出 NEEDLE_SECRET_LINE 与 TAIL_MARKER_999。')
    })

    const app = await createUnifiedRuntime({
      workspaceRoot: root,
      permissionMode: 'full-auto',
      budget: { maxToolOutputBytes: 2_048 },
      resilience: { maxRetries: 2, sleep: async () => {} },
      model: {
        baseUrl: 'https://fixture.invalid/v1',
        apiKey: FAKE_KEY,
        modelId: 'fixture-unified-model',
        reasoningEffort: 'high',
        fetch: transport,
      },
    })
    runtimes.push(app)

    const res = await app.run('运行命令并查找关键标记')
    expect(res.stopReason).toBe('completed')
    expect(res.output).toContain('NEEDLE_SECRET_LINE')
    expect(httpAttempts).toBe(4)
  })

  it('supports project-scoped persistent memory with fast/auto recall, manual consolidation, slot deletion, and restart recovery', async () => {
    let consolidationDone!: () => void
    const consolidationPromise = new Promise<void>(r => { consolidationDone = r })
    const capturedSystemPrompts: string[] = []

    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> }
      const sys = body.messages[0]?.content ?? ''
      const userMsg = body.messages.at(-1)?.content ?? ''

      // 识别巩固器调用，返回合法状态槽 JSON（引用真实 episode ID）
      if (sys.includes('异步心智状态巩固器')) {
        const epMatch = userMsg.match(/\[([^\s|\]]+)\s*\|/)
        const epId = epMatch?.[1] ?? 'unknown'
        return finalReply(
          JSON.stringify({
            operations: [
              {
                op: 'add',
                dimension: 'shared.project_rules',
                content: '线上数据库表变更必须使用 gh-ost 并附带回滚 SQL',
                scope: '生产变更',
                status: 'active',
                epistemic: 'observed',
                source_episode_ids: [epId],
              },
            ],
          }),
        )
      }

      capturedSystemPrompts.push(sys)
      return finalReply('已收到并记住该规范。')
    })

    const app1 = await createUnifiedRuntime({
      workspaceRoot: root,
      permissionMode: 'ask',
      memory: {
        mode: 'auto',
        onConsolidate: () => consolidationDone(),
      },
      model: {
        baseUrl: 'https://fixture.invalid/v1',
        apiKey: FAKE_KEY,
        modelId: 'fixture-unified-model',
        reasoningEffort: 'high',
        fetch: transport,
      },
    })
    runtimes.push(app1)

    expect(app1.memoryMode).toBe('auto')
    const turn1 = await app1.run('以后线上表结构变更必须用 gh-ost 且必须附带回滚 SQL。')
    expect(turn1.stopReason).toBe('completed')

    // 默认每轮完成后自动触发后台静默巩固，无需手动调用
    await consolidationPromise
    const snap1 = app1.getMemorySnapshot()
    expect(snap1.episodeCount).toBe(2)
    expect(snap1.activeSlotCount).toBe(1)
    expect(snap1.entries[0]?.content).toContain('gh-ost')

    // 模拟重启：新建同项目运行时自动从 <runsDirectory>/memory/ 恢复状态槽，并在下一轮快路径注入 systemPrompt
    await app1.dispose()
    const app2 = await createUnifiedRuntime({
      workspaceRoot: root,
      permissionMode: 'ask',
      memory: { mode: 'auto', autoConsolidateEveryTurns: 4 },
      model: {
        baseUrl: 'https://fixture.invalid/v1',
        apiKey: FAKE_KEY,
        modelId: 'fixture-unified-model',
        reasoningEffort: 'high',
        fetch: transport,
      },
    })
    runtimes.push(app2)

    expect(app2.getMemorySnapshot().activeSlotCount).toBe(1)
    const turn2 = await app2.run('帮我写一个订单表新增索引的迁移脚本。')
    expect(turn2.stopReason).toBe('completed')
    expect(app2.getLastMemoryRecall()?.debugMetadata?.route).toBe('fast')
    expect(capturedSystemPrompts.at(-1)).toContain('<memory_context strategy="mindmem">')
    expect(capturedSystemPrompts.at(-1)).toContain('gh-ost')

    // 手动删除单条状态槽与清空验证
    expect(await app2.deleteMemorySlot('s1')).toBe(true)
    expect(app2.getMemorySnapshot().totalSlotCount).toBe(0)
    await app2.clearMemory()
    expect(app2.getMemorySnapshot().episodeCount).toBe(0)
  })

  it('coalesces overlapping turns via follow-up background consolidation without dropping new episodes', async () => {
    let consolCalls = 0
    let releaseFirstConsol!: () => void
    let firstConsolEntered!: () => void
    const firstEnteredPromise = new Promise<void>(r => { firstConsolEntered = r })
    let secondConsolDone!: () => void
    const secondDonePromise = new Promise<void>(r => { secondConsolDone = r })

    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> }
      const sys = body.messages[0]?.content ?? ''
      const userMsg = body.messages.at(-1)?.content ?? ''
      if (sys.includes('异步心智状态巩固器')) {
        consolCalls += 1
        const currentCall = consolCalls
        if (currentCall === 1) {
          firstConsolEntered()
          await new Promise<void>(r => { releaseFirstConsol = r })
        }
        const epMatch = userMsg.match(/\[([^\s|\]]+)\s*\|/)
        const epId = epMatch?.[1] ?? 'unknown'
        return finalReply(
          JSON.stringify({
            operations: [
              {
                op: 'add',
                dimension: 'shared.project_rules',
                content: `自动提取规则 #${currentCall}`,
                epistemic: 'observed',
                source_episode_ids: [epId],
              },
            ],
          }),
        )
      }
      return finalReply('好的，收到。')
    })

    const app = await createUnifiedRuntime({
      workspaceRoot: root,
      permissionMode: 'ask',
      memory: {
        mode: 'auto',
        onConsolidate: () => {
          if (consolCalls >= 2) secondConsolDone()
        },
      },
      model: {
        baseUrl: 'https://fixture.invalid/v1',
        apiKey: FAKE_KEY,
        modelId: 'fixture-unified-model',
        reasoningEffort: 'high',
        fetch: transport,
      },
    })
    runtimes.push(app)

    // 第 1 轮结束后后台巩固挂起中，立刻完成第 2 轮
    await app.run('第一轮：缓存统一改用 Valkey 8.0')
    await firstEnteredPromise
    await app.run('第二轮：告警阈值改为 P99 > 120ms')

    // 放行第 1 批巩固后，应自动触发尾随续跑消化第 2 轮，最终待提取情节归零
    releaseFirstConsol()
    await secondDonePromise
    const snap = app.getMemorySnapshot()
    expect(consolCalls).toBe(2)
    expect(snap.episodeCount).toBe(4)
    expect(snap.pendingEpisodeCount).toBe(0)
    expect(snap.activeSlotCount).toBe(2)
  })
})
