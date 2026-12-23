/**
 * JSONL 轨迹服务公开出口：每个 Round 一个追加日志，先脱敏后写入。
 * 边界：只依赖内核事件/Cordis/文件 API；仅支持查看，不支持从日志自动恢复。
 */
import { Service, type Context } from 'cordis'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { LoopTraceRecord, TrajectoryObserver } from '../../kernel/index.js'

declare module 'cordis' { interface Context { trace: TrajectoryObserver } }

/** 轨迹保存配置。 */
export interface JsonlTraceOptions {
  /** 本地输出目录；默认由 Recipe 指定为工作区 runs。 */
  directory: string
  /** 统一脱敏函数，不允许在写入后补救。 */
  redact: (value: unknown) => unknown
  /** 保存路径通知，用于 CLI 定位与验证，不携带请求内容。 */
  onPath?: (path: string) => void
  /** 已落盘且已脱敏的事件通知；观察器与 JSONL 文件共享同一份脱敏结果，不得改变已保存记录。 */
  onRecord?: (record: LoopTraceRecord) => void
}

/** 每次 append 打开/关闭文件，无跨请求悬挂句柄；相同实例串行写入。 */
export class JsonlTrace extends Service implements TrajectoryObserver {
  private readonly paths = new Map<string, string>()
  private writes: Promise<void> = Promise.resolve()
  constructor(ctx: Context, private readonly options: JsonlTraceOptions) {
    super(ctx, 'trace')
    ctx.effect(() => async () => { await this.writes.catch(() => {}); this.paths.clear() }, 'trace:drain')
  }

  /** 独占创建 Round 文件；写失败保持拒绝状态，禁止继续悄悄写无记录的运行。 */
  append(record: LoopTraceRecord): Promise<void> {
    const copy = structuredClone(record)
    const write = this.writes.then(async () => {
      if (!/^[A-Za-z0-9-]{1,80}$/.test(copy.roundId) || !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(copy.at)) throw new Error('trace_id_invalid')
      await mkdir(this.options.directory, { recursive: true, mode: 0o700 })
      let path = this.paths.get(copy.roundId)
      // Why: 先统一脱敏再落盘，并将同一份已脱敏记录派发给观察者/SSE，杜绝原始密钥或思考正文泄露到外层 UI。
      const redacted = this.options.redact(copy) as LoopTraceRecord
      const line = JSON.stringify(redacted) + '\n'
      if (!path) {
        if (copy.type !== 'round_started') throw new Error('trace_round_missing')
        path = join(this.options.directory, `${copy.at.replace(/[:.]/g, '-')}-${copy.roundId}.jsonl`)
        await writeFile(path, line, { flag: 'wx', mode: 0o600 })
        this.paths.set(copy.roundId, path)
        try { this.options.onPath?.(path) } catch { /* 观察通知失败不影响已完成的落盘。 */ }
      } else await appendFile(path, line, { mode: 0o600 })
      if (copy.type === 'round_finished') this.paths.delete(copy.roundId)
      try { this.options.onRecord?.(structuredClone(redacted)) } catch { /* UI 通知不能回滚或重放工具。 */ }
    })
    this.writes = write
    return write
  }
}
