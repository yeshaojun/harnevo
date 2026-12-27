/**
 * 高危命令基础拦截中间件（挂载至 `ToolRegistry.useMiddleware()`）。
 *
 * 职责：在 `bash` 工具真正派生子进程前拦截明显破坏性、提权、远程脚本管道执行及凭证倾倒命令。
 * 边界：属于防御纵深第一层规则拦截，不宣称等价于 OS 级容器沙箱；仅依赖 `cordis` 与 `plugins/tool-registry`。
 */

import type { Component, Context } from 'cordis'
import type { ToolMiddleware } from '../tool-registry/index.js'
import type { BashArgs } from './bash.js'

interface CommandRule {
  readonly id: string
  readonly reason: string
  readonly pattern: RegExp
}

const HIGH_RISK_RULES: readonly CommandRule[] = [
  {
    id: 'privilege_escalation',
    reason: '禁止提权命令（sudo / su / doas）',
    pattern: /(?:^|[;&|]\s*)(?:sudo|su|doas)(?:\s|$)/i,
  },
  {
    id: 'destructive_rm',
    reason: '禁止针对根目录、家目录或上级目录的强制递归删除',
    pattern: /\brm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+){1,3}(?:\/(?:\s|$|\*)|~(?:\s|$|\/)|\.\.(?:\s|$|\/))/,
  },
  {
    id: 'disk_or_system_ops',
    reason: '禁止底层磁盘破坏或系统关机重启命令',
    pattern: /(?:^|[;&|]\s*)(?:mkfs(?:\.[a-z0-9]+)?|fdisk|diskutil\s+erase|dd\s+if=|shutdown|reboot|halt|poweroff)(?:\s|$)/i,
  },
  {
    id: 'fork_bomb',
    reason: '禁止 Fork Bomb 表达式',
    pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;/,
  },
  {
    id: 'remote_pipe_exec',
    reason: '禁止将远程下载内容直接管道交给 Shell 或解释器执行',
    // Why: 严格拦截 `curl/wget ... | sh/bash/zsh/dash` 及无 `-c`/`-e` 的 `| python3` / `| node`（直接把远程流当代码执行），
    // 同时放行 `curl ... | python3 -c "json.load(sys.stdin)"` 或 `| node -e "..."` 这类仅解析 stdin 数据的安全调试命令。
    pattern: /\b(?:curl|wget)\b[^|]*\|\s*(?:(?:sh|bash|zsh|dash)\b|(?:python3?|node)(?!\s+(?:-[a-zA-Z]*[ce]\b|--eval\b))(?:\s|$))/i,
  },
  {
    id: 'env_or_secret_dump',
    reason: '禁止通过命令直接读取 .env、私钥或整表倾倒环境变量',
    pattern: /(?:^|[;&|]\s*)(?:env|printenv)(?:\s*$|\s*[;&|])|(?:^|\s)\.env(?:\.|\s|$|[;&|])|(?:id_rsa|id_ed25519|\.pem\b|\.key\b)/i,
  },
]

/** 检测命令是否命中高危拦截规则；命中时返回规则说明，否则返回 null。 */
export function matchHighRiskCommand(command: string): { id: string; reason: string } | null {
  for (const rule of HIGH_RISK_RULES) {
    if (rule.pattern.test(command)) {
      return { id: rule.id, reason: rule.reason }
    }
  }
  return null
}

/** 创建高危命令拦截洋葱中间件（仅拦截 `bash` 工具调用，其他工具直接放行）。 */
export function createBashSafetyMiddleware(): ToolMiddleware {
  return async (ctx, next) => {
    if (ctx.tool.name !== 'bash') {
      return next()
    }
    const args = ctx.parsedArgs as BashArgs
    const hit = matchHighRiskCommand(args.command)
    if (hit) {
      return {
        status: 'error',
        output: `command_blocked[${hit.id}]: ${hit.reason}`,
      }
    }
    return next()
  }
}

/** 创建高危命令拦截 Cordis 插件：挂载到 `ctx.tools` 中间件链，Fiber 卸载时自动摘除。 */
export function createBashSafetyPlugin(): Component.Object<void> {
  return {
    name: 'middleware-bash-safety',
    inject: ['tools'],
    apply(ctx: Context) {
      ctx.tools.useMiddleware(createBashSafetyMiddleware())
    },
  }
}
