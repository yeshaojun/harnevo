/**
 * 原子文件会话存储（FileStateStore）与 Cordis 顶层 `ctx.store` 服务实现。
 *
 * 职责：将脱敏后的多轮会话以 `runs/sessions/<sessionId>.json`（formatVersion: 1）原子落盘，
 * 启动时自动加载全部历史会话、隔离损坏文件并对遗留 `running` 轮次执行副作用核对与中断标记。
 * 边界与依赖方向：依赖 `cordis`、`kernel` 与 Node 标准库，严禁写入未脱敏凭证。
 */

import { Service, type Context } from 'cordis'
import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import type { Message } from '../../kernel/index.js'
import { inspectInterruptedRound } from './recovery.js'
import {
  STATE_STORE_FORMAT_VERSION,
  type PersistedSession,
  type PersistedTurn,
  type StateStore,
  type StateStoreLoadResult,
} from './types.js'

declare module 'cordis' {
  interface Context {
    /** 持久化会话与断点恢复存储服务。 */
    store: StateStore
  }
}

const SAFE_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/

/** 文件存储配置选项。 */
export interface FileStateStoreOptions {
  /** 会话存储目录（默认 `<runsDirectory>/sessions`）。 */
  readonly directory: string
  /** 统一文本脱敏函数，落盘前屏蔽全部已知密钥与凭证。 */
  readonly redactText?: (text: string) => string
}

/** 校验 sessionId 合法性，严防路径穿越。 */
export function isSafeSessionId(sessionId: string): boolean {
  return SAFE_SESSION_ID_RE.test(sessionId) && !sessionId.includes('..')
}

/** 对会话中的全部文本字段与消息上下文执行脱敏（不破坏结构）。 */
function redactSession(session: PersistedSession, redactText: (text: string) => string): PersistedSession {
  const redactMessage = (msg: Message): Message => {
    if (msg.role === 'tool') {
      return {
        role: 'tool',
        result: {
          ...msg.result,
          output: redactText(msg.result.output),
          rawOutput: undefined,
        },
      }
    }
    if (msg.role === 'assistant') {
      return {
        ...msg,
        content: redactText(msg.content),
        // 跨重启会话上下文只保留标准文本对话，不落盘供应商不透明思维链续接对象
        continuation: undefined,
      }
    }
    return {
      role: msg.role,
      content: redactText(msg.content),
    }
  }

  return {
    ...session,
    formatVersion: STATE_STORE_FORMAT_VERSION,
    title: redactText(session.title),
    turns: session.turns.map(turn => ({
      ...turn,
      input: redactText(turn.input),
      output: redactText(turn.output),
      ...(turn.recovery
        ? {
            recovery: {
              ...turn.recovery,
              summary: redactText(turn.recovery.summary),
              unverifiedEffects: turn.recovery.unverifiedEffects.map(effect => ({
                ...effect,
                ...(effect.target ? { target: redactText(effect.target) } : {}),
              })),
            },
          }
        : {}),
    })),
    contextMessages: session.contextMessages.map(redactMessage),
  }
}

/** 校验反序列化后的会话对象是否符合 formatVersion: 1 基本契约。 */
function isValidPersistedSession(raw: unknown): raw is PersistedSession {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const obj = raw as Record<string, unknown>
  return (
    obj.formatVersion === STATE_STORE_FORMAT_VERSION &&
    typeof obj.id === 'string' &&
    isSafeSessionId(obj.id) &&
    typeof obj.title === 'string' &&
    typeof obj.createdAt === 'string' &&
    typeof obj.updatedAt === 'string' &&
    Array.isArray(obj.turns) &&
    Array.isArray(obj.contextMessages)
  )
}

/** 同目录临时文件写入后原子 rename 替换，防止崩溃留下半截损坏 JSON。 */
async function atomicWriteJson(targetPath: string, payload: unknown): Promise<void> {
  const tempPath = `${targetPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(tempPath, JSON.stringify(payload, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    })
    await rename(tempPath, targetPath)
  } catch (error) {
    await unlink(tempPath).catch(() => {})
    throw error
  }
}

/**
 * 零外部依赖的原子 JSON 文件会话存储。
 */
export class FileStateStore implements StateStore {
  readonly directory: string
  private readonly redactText: (text: string) => string

  constructor(options: FileStateStoreOptions) {
    this.directory = resolve(options.directory)
    this.redactText = options.redactText ?? (value => value)
  }

  private sessionFilePath(sessionId: string): string {
    if (!isSafeSessionId(sessionId)) {
      throw new Error(`invalid_session_id:${sessionId}`)
    }
    return join(this.directory, `${sessionId}.json`)
  }

  async save(session: PersistedSession): Promise<void> {
    if (!isSafeSessionId(session.id)) {
      throw new Error(`invalid_session_id:${session.id}`)
    }
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const safeSession = redactSession(structuredClone(session), this.redactText)
    await atomicWriteJson(this.sessionFilePath(session.id), safeSession)
  }

  async get(sessionId: string): Promise<PersistedSession | null> {
    if (!isSafeSessionId(sessionId)) return null
    try {
      const raw = await readFile(this.sessionFilePath(sessionId), 'utf8')
      const parsed = JSON.parse(raw) as unknown
      return isValidPersistedSession(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  async delete(sessionId: string): Promise<boolean> {
    if (!isSafeSessionId(sessionId)) return false
    try {
      await unlink(this.sessionFilePath(sessionId))
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }

  async loadAndRecover(runsDirectory: string): Promise<StateStoreLoadResult> {
    let entries: string[]
    try {
      entries = await readdir(this.directory)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { sessions: [], recoveredInterruptedTurns: 0, corruptedFiles: [] }
      }
      throw error
    }

    const sessions: PersistedSession[] = []
    const corruptedFiles: string[] = []
    let recoveredInterruptedTurns = 0

    for (const fileName of entries) {
      if (!fileName.endsWith('.json')) continue
      const fullPath = join(this.directory, fileName)
      let parsed: unknown
      try {
        const raw = await readFile(fullPath, 'utf8')
        parsed = JSON.parse(raw)
      } catch {
        corruptedFiles.push(basename(fileName))
        continue
      }

      if (!isValidPersistedSession(parsed)) {
        corruptedFiles.push(basename(fileName))
        continue
      }

      // 检查并标记上次进程异常中断遗留的 running 轮次
      let mutated = false
      const updatedTurns: PersistedTurn[] = []
      for (const turn of parsed.turns) {
        if (turn.status !== 'running') {
          updatedTurns.push(turn)
          continue
        }
        mutated = true
        recoveredInterruptedTurns += 1
        const recovery = await inspectInterruptedRound(runsDirectory, turn.roundId, this.redactText)
        updatedTurns.push({
          ...turn,
          status: 'interrupted',
          detail: recovery.hasUnverifiedSideEffects ? 'interrupted_unverified_side_effects' : 'interrupted',
          output: turn.output || recovery.summary,
          includedInContext: false,
          finishedAt: turn.finishedAt ?? recovery.detectedAt,
          recovery,
        })
      }

      const finalSession: PersistedSession = mutated
        ? {
            ...parsed,
            updatedAt: new Date().toISOString(),
            turns: updatedTurns,
          }
        : parsed

      if (mutated) {
        await this.save(finalSession)
      }
      sessions.push(finalSession)
    }

    sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return { sessions, recoveredInterruptedTurns, corruptedFiles }
  }
}

/**
 * Cordis 顶层 `ctx.store` 服务封装：将 FileStateStore 挂载进统一运行时或工作台上下文。
 */
export class StateStoreService extends Service implements StateStore {
  private readonly impl: FileStateStore

  constructor(ctx: Context, options: FileStateStoreOptions) {
    super(ctx, 'store')
    this.impl = new FileStateStore(options)
  }

  loadAndRecover(runsDirectory: string): Promise<StateStoreLoadResult> {
    return this.impl.loadAndRecover(runsDirectory)
  }

  get(sessionId: string): Promise<PersistedSession | null> {
    return this.impl.get(sessionId)
  }

  save(session: PersistedSession): Promise<void> {
    return this.impl.save(session)
  }

  delete(sessionId: string): Promise<boolean> {
    return this.impl.delete(sessionId)
  }
}
