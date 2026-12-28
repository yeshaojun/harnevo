/**
 * 权限控制器与洋葱中间件实现（plugins/permission）。
 *
 * 职责：维护当前权限模式与本会话授权集合、按工具副作用等级评估放行/审批/拒绝策略、
 * 生成脱敏审批请求并向 ToolRegistry 提供定义可见性过滤与执行拦截双道防线。
 * 边界与依赖方向：仅依赖 `cordis` 与 `plugins/tool-registry` 公开出口，零修改内核与具体工具。
 */

import { randomUUID } from 'node:crypto'
import type { Component, Context } from 'cordis'
import type { RegisteredToolInfo, ToolExecutionOutcome, ToolMiddleware, ToolSideEffect } from '../tool-registry/index.js'
import {
  PERMISSION_MODES,
  type ApprovalHandler,
  type ApprovalRequest,
  type ApprovalResolution,
  type PermissionCheckResult,
  type PermissionControllerOptions,
  type PermissionMode,
} from './types.js'

const MAX_ARGS_PREVIEW_CHARS = 360

/**
 * 解析并归一化权限模式字符串；支持历史 `--mode coding` 映射到 `full-auto`、`read-only` 映射到 `ask`。
 */
export function normalizePermissionMode(raw: string): PermissionMode | null {
  const trimmed = raw.trim().toLowerCase()
  if (trimmed === 'coding') return 'full-auto'
  if (trimmed === 'read-only' || trimmed === 'readonly') return 'ask'
  if ((PERMISSION_MODES as readonly string[]).includes(trimmed)) {
    return trimmed as PermissionMode
  }
  return null
}

/** 返回面向中文 UI / CLI 的权限模式简短说明。 */
export function formatPermissionModeLabel(mode: PermissionMode): string {
  switch (mode) {
    case 'ask':
      return '逐次审批 (ask)'
    case 'auto-edit':
      return '自动编辑 (auto-edit)'
    case 'full-auto':
      return '全自动编码 (full-auto)'
  }
}

/**
 * 按权限模式与工具副作用等级执行静态策略判定（纯函数，Fail-Closed）。
 */
export function evaluatePermission(mode: PermissionMode, sideEffect: ToolSideEffect): PermissionCheckResult {
  if (sideEffect === 'read_only') {
    return { decision: 'allow', code: 'read_only_allowed', reason: '只读工具在所有权限模式下自动放行。' }
  }

  switch (mode) {
    case 'ask':
      return {
        decision: 'ask',
        code: 'approval_required',
        reason: '当前处于逐次审批模式（ask），写文件与执行命令前需要人工确认。',
      }
    case 'auto-edit':
      if (sideEffect === 'write') {
        return { decision: 'allow', code: 'auto_edit_allowed', reason: '自动编辑模式允许工作区内文件修改。' }
      }
      return {
        decision: 'ask',
        code: 'approval_required',
        reason: '当前处于自动编辑模式（auto-edit），执行命令前需要人工确认。',
      }
    case 'full-auto':
      return {
        decision: 'allow',
        code: 'full_auto_allowed',
        reason: '全自动编码模式允许工作区内受控读写与命令执行（高危拦截底线保持开启）。',
      }
  }
}

/** 从已校验入参提取简短、脱敏的操作摘要，供审批卡片/终端清晰展示。 */
function buildActionSummary(toolName: string, parsedArgs: unknown, redactText: (text: string) => string): string {
  const args = parsedArgs && typeof parsedArgs === 'object' ? (parsedArgs as Record<string, unknown>) : null
  if (args) {
    if (typeof args.command === 'string' && args.command.trim()) {
      const cmd = redactText(args.command.trim().replace(/\s+/g, ' '))
      return `${toolName}: ${cmd.length > 96 ? `${cmd.slice(0, 96)}…` : cmd}`
    }
    if (typeof args.path === 'string' && args.path.trim()) {
      return `${toolName}: ${redactText(args.path.trim())}`
    }
  }
  return `调用工具 ${toolName}`
}

/** 构造脱敏且受限长度的参数预览文本。 */
function buildArgsPreview(parsedArgs: unknown, redactText: (text: string) => string): string {
  let raw = ''
  try {
    raw = JSON.stringify(parsedArgs ?? {}, null, 2)
  } catch {
    raw = String(parsedArgs ?? '')
  }
  const redacted = redactText(raw)
  return redacted.length > MAX_ARGS_PREVIEW_CHARS
    ? `${redacted.slice(0, MAX_ARGS_PREVIEW_CHARS)}\n…[preview truncated]`
    : redacted
}

/**
 * 统一权限控制器：管理当前权限档位、本会话授权表与人工审批回调。
 */
export class PermissionController {
  private mode: PermissionMode
  private approvalHandler: ApprovalHandler | undefined
  private readonly approvalTimeoutMs: number | undefined
  private readonly sessionGrants = new Set<string>()
  private readonly onModeChange: ((mode: PermissionMode) => void) | undefined

  constructor(options: PermissionControllerOptions = {}) {
    this.mode = options.initialMode ?? 'ask'
    this.approvalHandler = options.approvalHandler
    this.approvalTimeoutMs =
      typeof options.approvalTimeoutMs === 'number' &&
      Number.isFinite(options.approvalTimeoutMs) &&
      options.approvalTimeoutMs > 0
        ? Math.floor(options.approvalTimeoutMs)
        : undefined
    this.onModeChange = options.onModeChange
  }

  /** 读取当前生效的权限模式。 */
  getMode(): PermissionMode {
    return this.mode
  }

  /**
   * 切换权限模式。
   * Why: 切换模式默认清空历史本会话授权，避免从较高权限降权到 `ask` 时意外沿用旧的免审批授权。
   */
  setMode(nextMode: PermissionMode, options: { readonly clearGrants?: boolean } = {}): void {
    const changed = this.mode !== nextMode
    this.mode = nextMode
    if (options.clearGrants ?? true) {
      this.sessionGrants.clear()
    }
    if (changed) {
      this.onModeChange?.(nextMode)
    }
  }

  /** 动态设置或替换人工审批处理器（便于 CLI/Web/Eval 按生命周期绑定或解绑）。 */
  setApprovalHandler(handler: ApprovalHandler | undefined): void {
    this.approvalHandler = handler
  }

  /** 查询指定工具是否已获得本会话免审批授权。 */
  hasSessionGrant(toolName: string): boolean {
    return this.sessionGrants.has(toolName)
  }

  /** 为指定工具授予本会话免审批权限。 */
  grantSession(toolName: string): void {
    this.sessionGrants.add(toolName)
  }

  /** 列出当前所有已授权免审批的工具名称。 */
  listSessionGrants(): readonly string[] {
    return [...this.sessionGrants]
  }

  /** 清空全部本会话免审批授权。 */
  clearSessionGrants(): void {
    this.sessionGrants.clear()
  }

  /**
   * 判断工具在当前权限模式下是否应对模型暴露 Schema（若未来扩展显式 deny 策略可自动隐藏）。
   */
  isToolVisible(info: RegisteredToolInfo): boolean {
    return evaluatePermission(this.mode, info.sideEffect).decision !== 'deny'
  }

  /**
   * 判定工具在当前权限下是否允许参与并发批调度。
   * Why: 凡当前权限模式下需要人工审批（且未获本会话免审批）的调用，强制走串行屏障，
   * 避免并发同时弹出多个审批卡片造成交互冲突。
   */
  isConcurrencyAllowed(info: RegisteredToolInfo): boolean {
    const check = evaluatePermission(this.mode, info.sideEffect)
    if (check.decision === 'allow') return true
    if (check.decision === 'ask') return this.sessionGrants.has(info.name)
    return false
  }

  /** 创建挂载到 ToolRegistry 的权限校验与人工审批洋葱中间件。 */
  createMiddleware(): ToolMiddleware {
    return async (ctx, next) => {
      const check = evaluatePermission(this.mode, ctx.tool.sideEffect)
      if (check.decision === 'allow') {
        return next()
      }
      if (check.decision === 'deny') {
        return {
          status: 'error',
          output: `permission_denied[${check.code}]: ${check.reason}（工具: ${ctx.tool.name}）`,
        }
      }

      // decision === 'ask'：先查本会话已授出的免审批授权
      if (this.sessionGrants.has(ctx.tool.name)) {
        return next()
      }

      if (!this.approvalHandler) {
        return {
          status: 'error',
          output: `permission_denied[approval_required]: 当前权限模式（${this.mode}）要求人工审批工具 ${ctx.tool.name}，但当前运行环境未配置交互审批，已安全拒绝。`,
        }
      }

      ctx.exec.signal.throwIfAborted()

      const request: ApprovalRequest = {
        id: randomUUID(),
        callId: ctx.call.id,
        toolName: ctx.tool.name,
        sideEffect: ctx.tool.sideEffect,
        mode: this.mode,
        summary: buildActionSummary(ctx.tool.name, ctx.parsedArgs, ctx.exec.redactText),
        argsPreview: buildArgsPreview(ctx.parsedArgs, ctx.exec.redactText),
        createdAt: new Date().toISOString(),
      }

      const approvalHandler = this.approvalHandler
      const approvalTimeoutMs = this.approvalTimeoutMs
      const makeApprovalTimeoutOutcome = (timeoutMs?: number): ToolExecutionOutcome => {
        const secHint = timeoutMs ? `超过 ${Math.max(1, Math.round(timeoutMs / 1000))} 秒` : ''
        return {
          status: 'not_executed',
          output: `permission_denied[approval_timeout]: 等待人工审批${secHint}未收到响应，本次工具调用（${ctx.tool.name}）尚未执行。注意：这并非文件过大或工具执行性能问题，请勿盲目拆分文件或重复重试，可向用户说明并等待确认。`,
        }
      }

      // Why: 等待人类点击审批与工具本身执行必须解耦；若内核下发了 runWithoutToolTimeout，
      // 审批期间暂停 toolTimeoutMs 计时（仍严格响应用户手动取消/整轮超时），彻底杜绝误报 tool_timeout。
      const awaitApproval = async (baseSignal: AbortSignal): Promise<ApprovalResolution | ToolExecutionOutcome> => {
        baseSignal.throwIfAborted()
        if (!approvalTimeoutMs) {
          return approvalHandler(request, baseSignal)
        }

        const localController = new AbortController()
        let timedOut = false
        const onBaseAbort = () => localController.abort(baseSignal.reason)
        baseSignal.addEventListener('abort', onBaseAbort, { once: true })
        const timer = setTimeout(() => {
          timedOut = true
          localController.abort(new Error('approval_timeout'))
        }, approvalTimeoutMs)

        try {
          return await new Promise<ApprovalResolution | ToolExecutionOutcome>((resolve, reject) => {
            const onLocalAbort = () => {
              if (timedOut) {
                resolve(makeApprovalTimeoutOutcome(approvalTimeoutMs))
              } else {
                reject(baseSignal.reason ?? new Error('approval_aborted'))
              }
            }
            localController.signal.addEventListener('abort', onLocalAbort, { once: true })
            Promise.resolve()
              .then(() => approvalHandler(request, localController.signal))
              .then(
                res => {
                  localController.signal.removeEventListener('abort', onLocalAbort)
                  if (timedOut) {
                    resolve(makeApprovalTimeoutOutcome(approvalTimeoutMs))
                  } else if (baseSignal.aborted) {
                    reject(baseSignal.reason ?? new Error('approval_aborted'))
                  } else {
                    resolve(res)
                  }
                },
                err => {
                  localController.signal.removeEventListener('abort', onLocalAbort)
                  if (timedOut) {
                    resolve(makeApprovalTimeoutOutcome(approvalTimeoutMs))
                  } else {
                    reject(err)
                  }
                },
              )
          })
        } finally {
          clearTimeout(timer)
          baseSignal.removeEventListener('abort', onBaseAbort)
        }
      }

      let resolutionOrOutcome: ApprovalResolution | ToolExecutionOutcome
      try {
        resolutionOrOutcome = ctx.exec.runWithoutToolTimeout
          ? await ctx.exec.runWithoutToolTimeout(runSignal => awaitApproval(runSignal))
          : await awaitApproval(ctx.exec.signal)
      } catch (error) {
        // 兼容旧调用路径（未下发 runWithoutToolTimeout）：若在审批等待期触发 tool_timeout，
        // 此时底层工具根本尚未执行，必须明确告知模型是审批超时而非工具执行卡死。
        const abortReason = ctx.exec.signal.reason as { detail?: unknown; message?: unknown } | undefined
        const isToolTimeoutDuringApproval =
          !ctx.exec.runWithoutToolTimeout &&
          ctx.exec.signal.aborted &&
          (abortReason?.detail === 'tool_timeout' || abortReason?.message === 'tool_timeout')
        if (isToolTimeoutDuringApproval) {
          return makeApprovalTimeoutOutcome()
        }
        // 取消或整轮超时导致的异常必须向上抛出，交由内核统一结算 cancelled / timeout，且此时工具尚未执行。
        if (ctx.exec.signal.aborted) {
          throw error
        }
        const detail = error instanceof Error ? error.message : 'approval_handler_failed'
        return {
          status: 'error',
          output: `permission_denied[approval_error]: 审批过程异常（${detail}），已安全拒绝执行 ${ctx.tool.name}。`,
        }
      }

      if ('status' in resolutionOrOutcome) {
        return resolutionOrOutcome
      }

      ctx.exec.signal.throwIfAborted()

      const resolution = resolutionOrOutcome
      if (resolution.decision === 'allow_session') {
        this.sessionGrants.add(ctx.tool.name)
        return next()
      }
      if (resolution.decision === 'allow_once') {
        return next()
      }

      const reasonSuffix = resolution.reason?.trim() ? `（原因：${resolution.reason.trim()}）` : ''
      return {
        status: 'error',
        output: `permission_denied[user_denied]: 用户拒绝执行工具 ${ctx.tool.name}${reasonSuffix}。请尊重用户决定，不要强行重复相同操作。`,
      }
    }
  }
}

/**
 * 创建权限治理 Cordis 插件：向 `ctx.tools` 注册定义可见性过滤器与权限拦截中间件，
 * 随 Fiber 卸载自动回收。
 */
export function createPermissionPlugin(controller: PermissionController): Component.Object<void> {
  return {
    name: 'plugin-permission',
    inject: ['tools'],
    apply(ctx: Context) {
      ctx.tools.addDefinitionFilter(info => controller.isToolVisible(info))
      ctx.tools.addConcurrencyGuard(info => controller.isConcurrencyAllowed(info))
      ctx.tools.useMiddleware(controller.createMiddleware())
    },
  }
}
