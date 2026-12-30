/**
 * Harnevo 本地 Web HTTP + SSE 服务器（基于 Node 原生 `node:http`，零外部框架依赖）。
 *
 * 职责：提供工作台静态资源、会话与运行 REST 接口、脱敏轨迹查询接口和 SSE 实时推送；
 * 强制仅监听本机回环地址，并对所有写接口实施同源与会话凭据（X-Harnevo-Token）校验。
 * 边界与依赖方向：依赖 `session-manager` 与 `ui/`；不直接操作模型 SDK 或原始未脱敏日志。
 */

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { basename, resolve } from 'node:path'
import { normalizeMemoryMode } from '../plugins/memory-mindmem/index.js'
import { normalizePermissionMode, type ApprovalDecision } from '../plugins/permission/index.js'
import { WorkbenchSessionManager } from './session-manager.js'
import type { WorkbenchServer, WorkbenchServerOptions } from './types.js'
import { workbenchClientScript } from './ui/client.js'
import { renderIndexHtml } from './ui/html.js'
import { workbenchCss } from './ui/styles.js'

const MAX_BODY_BYTES = 256 * 1024
const SSE_HEARTBEAT_MS = 15_000
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])

/** 发送标准 JSON 响应，默认禁止浏览器缓存。 */
function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(body)
}

/** 读取并解析受限大小的 JSON 请求体。 */
async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > MAX_BODY_BYTES) {
      throw Object.assign(new Error('请求体超过 256 KiB 上限。'), { statusCode: 413, code: 'body_too_large' })
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw Object.assign(new Error('请求体不是合法 JSON。'), { statusCode: 400, code: 'invalid_json' })
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error('请求体必须为 JSON 对象。'), { statusCode: 400, code: 'invalid_json' })
  }
  return parsed as Record<string, unknown>
}

/** 校验 Origin 是否为当前本机服务同源（无 Origin 时交由会话 Token 兜底，兼容同机受控调用与测试）。 */
function isAllowedOrigin(origin: string | undefined, expectedPort: number): boolean {
  if (!origin) return true
  try {
    const parsed = new URL(origin)
    if (parsed.protocol !== 'http:') return false
    const port = parsed.port ? Number(parsed.port) : 80
    return LOOPBACK_HOSTS.has(parsed.hostname) && port === expectedPort
  } catch {
    return false
  }
}

/** 常量时间比对会话凭据，防止普通字符串短路比较。 */
function verifyToken(expected: string, provided: string | undefined): boolean {
  if (!provided) return false
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(provided, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

/** 解析路由段：返回解码后的路径段数组。 */
function parsePathSegments(pathname: string): string[] {
  return pathname
    .split('/')
    .filter(Boolean)
    .map(segment => decodeURIComponent(segment))
}

/** 启动本地 Web 聊天与轨迹工作台服务。 */
export async function startWorkbenchServer(options: WorkbenchServerOptions = {}): Promise<WorkbenchServer> {
  const host = options.host ?? '127.0.0.1'
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`安全限制：本地工作台仅允许绑定回环地址（127.0.0.1 / localhost / ::1），拒绝绑定 "${host}"。`)
  }
  const requestedPort = options.port ?? 0
  if (!Number.isSafeInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new Error(`非法端口号：${requestedPort}，必须为 0–65535 的整数。`)
  }

  const workspaceRoot = resolve(options.workspaceRoot ?? process.cwd())
  const workspaceName = basename(workspaceRoot) || workspaceRoot
  const sessionToken = randomBytes(24).toString('hex')

  const manager = new WorkbenchSessionManager({
    mode: options.mode,
    permissionMode: options.permissionMode,
    contextStrategy: options.contextStrategy,
    memoryMode: options.memoryMode,
    workspaceRoot,
    runsDirectory: options.runsDirectory,
    projectRegistryFilePath: options.projectRegistryFilePath,
    homeDir: options.homeDir,
    pickDirectory: options.pickDirectory,
    createRuntime: options.createRuntime,
    recipeOptions: options.recipeOptions,
  })
  await manager.initialize()

  const sseClients = new Set<{ res: ServerResponse; unsubscribe: () => void; heartbeat: NodeJS.Timeout }>()
  let actualPort = requestedPort
  let closing: Promise<void> | null = null

  const server = createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET'
      const requestUrl = new URL(req.url ?? '/', `http://${host}:${actualPort}`)
      const pathname = requestUrl.pathname

      // 静态入口与资源
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const html = renderIndexHtml({ sessionToken, workspaceName })
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'",
        })
        res.end(html)
        return
      }

      if (method === 'GET' && pathname === '/assets/app.css') {
        res.writeHead(200, {
          'Content-Type': 'text/css; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(workbenchCss)
        return
      }

      if (method === 'GET' && pathname === '/assets/app.js') {
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(workbenchClientScript)
        return
      }

      // 所有非 GET 写接口强制同源与会话凭据校验
      if (method !== 'GET' && method !== 'HEAD') {
        const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined
        if (!isAllowedOrigin(origin, actualPort)) {
          sendJson(res, 403, { code: 'forbidden_origin', message: '拒绝非同源写请求。' })
          return
        }
        const provided = typeof req.headers['x-harnevo-token'] === 'string' ? req.headers['x-harnevo-token'] : undefined
        if (!verifyToken(sessionToken, provided)) {
          sendJson(res, 403, { code: 'invalid_token', message: '缺少或无效的会话凭据，请刷新页面后重试。' })
          return
        }
      }

      // SSE 实时事件流（支持 Last-Event-ID 与 ?lastEventId= 补发，绝不触发新运行）
      if (method === 'GET' && pathname === '/api/events') {
        const headerLastId = typeof req.headers['last-event-id'] === 'string' ? req.headers['last-event-id'] : undefined
        const queryLastId = requestUrl.searchParams.get('lastEventId') ?? undefined
        const rawLastId = headerLastId ?? queryLastId
        const parsedLastId = rawLastId !== undefined && /^\d+$/.test(rawLastId) ? Number(rawLastId) : undefined

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        })
        res.write(': connected\n\n')

        const unsubscribe = manager.subscribe((event) => {
          if (res.writableEnded) return
          res.write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`)
        }, parsedLastId)

        const heartbeat = setInterval(() => {
          if (!res.writableEnded) res.write(': ping\n\n')
        }, SSE_HEARTBEAT_MS)
        heartbeat.unref?.()

        const client = { res, unsubscribe, heartbeat }
        sseClients.add(client)

        const cleanup = () => {
          if (!sseClients.delete(client)) return
          clearInterval(heartbeat)
          unsubscribe()
        }
        req.on('close', cleanup)
        res.on('close', cleanup)
        return
      }

      // REST API
      if (method === 'GET' && pathname === '/api/state') {
        sendJson(res, 200, await manager.getState())
        return
      }

      if (method === 'GET' && pathname === '/api/sessions') {
        sendJson(res, 200, { sessions: manager.listSessions() })
        return
      }

      if (method === 'POST' && pathname === '/api/sessions') {
        const body = await readJsonBody(req)
        const title = typeof body.title === 'string' ? body.title : undefined
        const created = manager.createSession(title)
        sendJson(res, 201, created)
        return
      }

      if (method === 'POST' && pathname === '/api/runs/stop') {
        const result = manager.stopActiveRun()
        sendJson(res, 200, result)
        return
      }

      if (method === 'POST' && pathname === '/api/permission') {
        const body = await readJsonBody(req)
        const raw = typeof body.permissionMode === 'string'
          ? body.permissionMode
          : typeof body.mode === 'string'
            ? body.mode
            : ''
        const normalized = normalizePermissionMode(raw)
        if (!normalized) {
          sendJson(res, 400, {
            code: 'invalid_permission_mode',
            message: '无效的权限模式，仅支持 ask、auto-edit 或 full-auto。',
          })
          return
        }
        const outcome = manager.setPermissionMode(normalized)
        if (!outcome.ok) {
          sendJson(res, outcome.statusCode, { code: outcome.code, message: outcome.message })
          return
        }
        sendJson(res, 200, outcome)
        return
      }

      if (method === 'POST' && pathname === '/api/permission/grants/clear') {
        sendJson(res, 200, manager.clearSessionGrants())
        return
      }

      if (method === 'GET' && pathname === '/api/memory') {
        sendJson(res, 200, manager.getMemoryState())
        return
      }

      if (method === 'GET' && pathname === '/api/memory/episodes') {
        const rawIds = requestUrl.searchParams.get('ids') ?? ''
        const ids = rawIds ? rawIds.split(',').map((s) => s.trim()).filter(Boolean) : []
        sendJson(res, 200, { episodes: manager.getMemoryEpisodes(ids) })
        return
      }

      if (method === 'POST' && pathname === '/api/memory/mode') {
        const body = await readJsonBody(req)
        const raw = typeof body.mode === 'string'
          ? body.mode
          : typeof body.memoryMode === 'string'
            ? body.memoryMode
            : ''
        const normalized = normalizeMemoryMode(raw)
        if (!normalized) {
          sendJson(res, 400, {
            code: 'invalid_memory_mode',
            message: '无效的记忆模式，仅支持 off、fast、auto 或 mind。',
          })
          return
        }
        const outcome = manager.setMemoryMode(normalized)
        if (!outcome.ok) {
          sendJson(res, outcome.statusCode, { code: outcome.code, message: outcome.message })
          return
        }
        sendJson(res, 200, outcome)
        return
      }

      if (method === 'POST' && pathname === '/api/memory/consolidate') {
        const outcome = await manager.consolidateMemory()
        if (!outcome.ok) {
          sendJson(res, outcome.statusCode, { code: outcome.code, message: outcome.message })
          return
        }
        sendJson(res, 200, outcome)
        return
      }

      if (method === 'POST' && pathname === '/api/memory/clear') {
        const outcome = await manager.clearMemory()
        if (!outcome.ok) {
          sendJson(res, outcome.statusCode, { code: outcome.code, message: outcome.message })
          return
        }
        sendJson(res, 200, outcome)
        return
      }

      if (method === 'GET' && pathname === '/api/projects') {
        const projects = await manager.listProjects()
        sendJson(res, 200, { projects, activeProjectPath: manager.workspaceRoot })
        return
      }

      if (method === 'POST' && pathname === '/api/projects/switch') {
        const body = await readJsonBody(req)
        const targetPath = typeof body.path === 'string' ? body.path : ''
        const outcome = await manager.switchProject(targetPath)
        if (!outcome.ok) {
          sendJson(res, outcome.statusCode, { code: outcome.code, message: outcome.message })
          return
        }
        sendJson(res, 200, outcome)
        return
      }

      if (method === 'POST' && pathname === '/api/projects/pick') {
        const picked = await manager.pickDirectory()
        sendJson(res, 200, picked)
        return
      }

      if (method === 'GET' && pathname === '/api/fs/browse') {
        const rawPath = requestUrl.searchParams.get('path') ?? undefined
        const browsed = await manager.browseDirectory(rawPath)
        if (!browsed.ok) {
          sendJson(res, 400, { code: 'browse_failed', message: browsed.message })
          return
        }
        sendJson(res, 200, browsed.data)
        return
      }

      if (method === 'GET' && pathname === '/api/traces') {
        const traces = await manager.listTraces()
        sendJson(res, 200, { traces })
        return
      }

      if (method === 'GET' && pathname === '/api/evals') {
        const evals = await manager.listEvals()
        sendJson(res, 200, { evals })
        return
      }

      if (method === 'GET' && pathname === '/api/evals/compare') {
        const baseline = requestUrl.searchParams.get('baseline') ?? ''
        const candidate = requestUrl.searchParams.get('candidate') ?? ''
        if (!baseline || !candidate) {
          sendJson(res, 400, { code: 'invalid_compare_params', message: '请同时提供 baseline 与 candidate 运行 ID。' })
          return
        }
        const comparison = await manager.compareEvals(baseline, candidate)
        if (!comparison) {
          sendJson(res, 404, { code: 'eval_run_not_found', message: '未找到指定的基线或候选评测记录。' })
          return
        }
        sendJson(res, 200, comparison)
        return
      }

      const segments = parsePathSegments(pathname)

      if (
        method === 'POST' &&
        segments.length === 4 &&
        segments[0] === 'api' &&
        segments[1] === 'approvals' &&
        segments[3] === 'resolve'
      ) {
        const body = await readJsonBody(req)
        const decision = body.decision
        if (decision !== 'allow_once' && decision !== 'allow_session' && decision !== 'deny') {
          sendJson(res, 400, {
            code: 'invalid_approval_decision',
            message: 'decision 必须为 allow_once、allow_session 或 deny。',
          })
          return
        }
        const reason = typeof body.reason === 'string' ? body.reason : undefined
        const outcome = manager.resolveApproval(segments[2]!, decision as ApprovalDecision, reason)
        if (!outcome.ok) {
          sendJson(res, outcome.statusCode, { code: outcome.code, message: outcome.message })
          return
        }
        sendJson(res, 200, outcome)
        return
      }

      if (method === 'GET' && segments.length === 3 && segments[0] === 'api' && segments[1] === 'evals') {
        const detail = await manager.getEvalRun(segments[2]!)
        if (!detail) {
          sendJson(res, 404, { code: 'eval_run_not_found', message: '未找到指定评测记录。' })
          return
        }
        sendJson(res, 200, detail)
        return
      }

      if (
        method === 'GET' &&
        segments.length === 6 &&
        segments[0] === 'api' &&
        segments[1] === 'evals' &&
        segments[3] === 'trials' &&
        segments[5] === 'trace'
      ) {
        const trace = await manager.getEvalTrialTrace(segments[2]!, segments[4]!)
        if (!trace) {
          sendJson(res, 404, { code: 'eval_trace_not_found', message: '未找到该评测 Trial 的脱敏轨迹。' })
          return
        }
        sendJson(res, 200, trace)
        return
      }

      if (
        method === 'DELETE' &&
        segments.length === 4 &&
        segments[0] === 'api' &&
        segments[1] === 'memory' &&
        segments[2] === 'slots'
      ) {
        const outcome = await manager.deleteMemorySlot(segments[3]!)
        if (!outcome.ok) {
          sendJson(res, outcome.statusCode, { code: outcome.code, message: outcome.message })
          return
        }
        sendJson(res, 200, outcome)
        return
      }

      if (method === 'DELETE' && segments.length === 3 && segments[0] === 'api' && segments[1] === 'projects') {
        const outcome = await manager.removeProject(segments[2]!)
        if (!outcome.ok) {
          sendJson(res, outcome.statusCode, { code: outcome.code, message: outcome.message })
          return
        }
        sendJson(res, 200, outcome)
        return
      }

      if (method === 'GET' && segments.length === 3 && segments[0] === 'api' && segments[1] === 'sessions') {
        const session = manager.getSession(segments[2]!)
        if (!session) {
          sendJson(res, 404, { code: 'session_not_found', message: '目标会话不存在。' })
          return
        }
        sendJson(res, 200, session)
        return
      }

      if (method === 'DELETE' && segments.length === 3 && segments[0] === 'api' && segments[1] === 'sessions') {
        const outcome = await manager.deleteSession(segments[2]!)
        if (!outcome.ok) {
          sendJson(res, outcome.statusCode, { code: outcome.code, message: outcome.message })
          return
        }
        sendJson(res, 200, outcome)
        return
      }

      if (method === 'POST' && segments.length === 4 && segments[0] === 'api' && segments[1] === 'sessions' && segments[3] === 'fork') {
        const body = await readJsonBody(req)
        const upToTurnId = typeof body.upToTurnId === 'string' ? body.upToTurnId : undefined
        const title = typeof body.title === 'string' ? body.title : undefined
        const outcome = manager.forkSession(segments[2]!, {
          ...(upToTurnId ? { upToTurnId } : {}),
          ...(title ? { title } : {}),
        })
        if (!outcome.ok) {
          sendJson(res, outcome.statusCode, { code: outcome.code, message: outcome.message })
          return
        }
        sendJson(res, 201, outcome.session)
        return
      }

      if (
        method === 'POST' &&
        segments.length === 6 &&
        segments[0] === 'api' &&
        segments[1] === 'sessions' &&
        segments[3] === 'turns' &&
        segments[5] === 'resume'
      ) {
        const body = await readJsonBody(req)
        const confirmSideEffectsChecked = body.confirmSideEffectsChecked === true
        const outcome = manager.resumeTurn(segments[2]!, segments[4]!, { confirmSideEffectsChecked })
        if (!outcome.ok) {
          sendJson(res, outcome.statusCode, { code: outcome.code, message: outcome.message })
          return
        }
        sendJson(res, 202, {
          turn: outcome.turn,
          activeRun: outcome.activeRun,
        })
        return
      }

      if (method === 'POST' && segments.length === 4 && segments[0] === 'api' && segments[1] === 'sessions' && segments[3] === 'runs') {
        const body = await readJsonBody(req)
        const input = typeof body.input === 'string' ? body.input : ''
        const outcome = manager.submitPrompt(segments[2]!, input)
        if (!outcome.ok) {
          sendJson(res, outcome.statusCode, { code: outcome.code, message: outcome.message })
          return
        }
        sendJson(res, 202, {
          turn: outcome.turn,
          activeRun: outcome.activeRun,
        })
        return
      }

      if (method === 'GET' && segments.length === 3 && segments[0] === 'api' && segments[1] === 'traces') {
        const trace = await manager.getTrace(segments[2]!)
        if (!trace) {
          sendJson(res, 404, { code: 'trace_not_found', message: '未找到指定轨迹记录。' })
          return
        }
        sendJson(res, 200, trace)
        return
      }

      sendJson(res, 404, { code: 'not_found', message: '未找到请求的接口路径。' })
    } catch (error) {
      const statusCode = typeof (error as { statusCode?: unknown })?.statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500
      const code = typeof (error as { code?: unknown })?.code === 'string'
        ? (error as { code: string }).code
        : 'internal_error'
      const message = error instanceof Error ? error.message : '服务处理请求时发生异常。'
      if (!res.headersSent) {
        sendJson(res, statusCode, { code, message })
      } else if (!res.writableEnded) {
        res.end()
      }
    }
  })

  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen)
      server.listen(requestedPort, host, () => {
        server.off('error', rejectListen)
        resolveListen()
      })
    })
  } catch (error) {
    await manager.dispose()
    throw error
  }

  const address = server.address() as AddressInfo | null
  if (!address || typeof address === 'string') {
    await manager.dispose()
    throw new Error('无法获取本地工作台监听端口。')
  }
  actualPort = address.port
  const displayHost = host.includes(':') ? `[${host}]` : host
  const url = `http://${displayHost}:${actualPort}`

  return {
    url,
    host,
    port: actualPort,
    sessionToken,
    getState: () => manager.getState(),
    close() {
      if (!closing) {
        closing = (async () => {
          for (const client of sseClients) {
            clearInterval(client.heartbeat)
            client.unsubscribe()
            if (!client.res.writableEnded) client.res.end()
          }
          sseClients.clear()
          await manager.dispose()
          await new Promise<void>((resolveClose) => {
            server.close(() => resolveClose())
            server.closeAllConnections?.()
          })
        })()
      }
      return closing
    },
  }
}
