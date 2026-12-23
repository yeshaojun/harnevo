/**
 * 脱敏模块公开出口：处理已知凭证与常见秘密字段，供工具与轨迹共用。
 * 边界：无 I/O；不声称识别所有敏感自然语言，调用方仍须限制可读取文件范围。
 */

/** 创建文本脱敏函数；不修改原配置或环境变量。 */
export function createTextRedactor(secrets: readonly string[] = []): (text: string) => string {
  const known = [...secrets].filter(Boolean).sort((a, b) => b.length - a.length)
  return text => {
    let value = text
    for (const secret of known) value = value.split(secret).join('[REDACTED]')
    return value
      .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
      .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
      .replace(/(["']?(?:api[_-]?key|access[_-]?token|password|secret)["']?\s*[=:]\s*["']?)[^\s"',;]+/gi, '$1[REDACTED]')
  }
}

/** 创建日志脱敏器；原始推理/续接状态只保留存在与长度标记，不默认完整落盘。 */
export function createTraceRedactor(secrets: readonly string[] = []): (value: unknown) => unknown {
  const text = createTextRedactor(secrets)
  function walk(value: unknown, key = '', depth = 0): unknown {
    if (/^(authorization|api[_-]?key|password|secret|access[_-]?token)$/i.test(key)) return '[REDACTED]'
    if (/^(reasoning_content|reasoning|reasoning_details|continuation)$/i.test(key)) {
      return `[REDACTED ${key}; ${typeof value === 'string' ? value.length + ' chars' : 'opaque state'}]`
    }
    if (depth > 40) return '[REDACTED depth limit]'
    if (typeof value === 'string') return text(value)
    if (Array.isArray(value)) return value.map(item => walk(item, '', depth + 1))
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k, depth + 1)]))
    return value
  }
  return value => walk(value)
}
