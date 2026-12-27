/**
 * UTF-8 安全的头尾保留截断器（Head 35% + Omission/Pointer + Tail 65%）。
 *
 * 职责：替代传统纯头部截断，在严格不超过 `maxBytes` 的前提下优先保留输出头部上下文与尾部报错堆栈，
 * 并尽量对齐换行符且绝不截断多字节 UTF-8 字符产生乱码。
 */

const DEFAULT_HEAD_RATIO = 0.35

/** 从头部解码不超过 `maxBytes` 的完整 UTF-8 前缀。 */
function sliceUtf8Prefix(buf: Buffer, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  const limit = Math.min(buf.length, maxBytes)
  return new TextDecoder('utf-8').decode(buf.subarray(0, limit), { stream: true })
}

/** 从尾部解码不超过 `maxBytes` 的完整 UTF-8 后缀（跳过开头半截 continuation byte `10xxxxxx`）。 */
function sliceUtf8Suffix(buf: Buffer, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  let start = Math.max(0, buf.length - maxBytes)
  // UTF-8 continuation bytes satisfy (byte & 0xc0) === 0x80; skip them so we land on a valid leading byte.
  while (start < buf.length && (buf[start]! & 0xc0) === 0x80) {
    start += 1
  }
  return new TextDecoder('utf-8').decode(buf.subarray(start))
}

/** 尽量将头部截断对齐到最后一个换行符（不损失过多内容时）。 */
function alignHeadToNewline(text: string): string {
  const idx = text.lastIndexOf('\n')
  if (idx > Math.floor(text.length * 0.6)) {
    return text.slice(0, idx)
  }
  return text
}

/** 尽量将尾部截断对齐到第一个换行符（不损失过多内容时）。 */
function alignTailToNewline(text: string): string {
  const idx = text.indexOf('\n')
  if (idx >= 0 && idx < Math.floor(text.length * 0.35)) {
    return text.slice(idx + 1)
  }
  return text
}

/** 统计文本行数（空串计 0 行）。 */
export function countLines(text: string): number {
  if (!text) return 0
  let lines = 1
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) lines += 1
  }
  return lines
}

/**
 * 执行头尾保留截断，并在中部插入省略说明（含可选 Artifact 读取指针）。
 * 严格保证输出 UTF-8 字节数 <= `maxBytes`。
 */
export function truncateHeadTailUtf8(
  text: string,
  maxBytes: number,
  options: {
    readonly headRatio?: number
    readonly artifactId?: string
  } = {},
): {
  readonly truncated: boolean
  readonly output: string
  readonly totalBytes: number
  readonly totalLines: number
} {
  const rawBuf = Buffer.from(text, 'utf8')
  const totalBytes = rawBuf.length
  const totalLines = countLines(text)

  if (maxBytes <= 0) {
    return { truncated: totalBytes > 0, output: '', totalBytes, totalLines }
  }
  if (totalBytes <= maxBytes) {
    return { truncated: false, output: text, totalBytes, totalLines }
  }

  const headRatio = Math.min(0.8, Math.max(0.1, options.headRatio ?? DEFAULT_HEAD_RATIO))
  const pointerHint = options.artifactId
    ? `完整脱敏输出已卸载至 artifact "${options.artifactId}"，如需查阅中间或完整细节请调用 read_artifact(artifactId="${options.artifactId}", offset=..., limit=..., query="...")。`
    : '已按头尾保留策略截断，优先保留起始上下文与末尾报错堆栈。'

  const marker = `\n\n...[输出过大：共 ${totalBytes} 字节 / ${totalLines} 行，已保留头尾片段；${pointerHint}]...\n\n`
  const markerBytes = Buffer.byteLength(marker, 'utf8')

  if (markerBytes >= maxBytes) {
    const compactMarker = options.artifactId
      ? `\n[truncated; artifact=${options.artifactId}]`
      : '\n[output truncated]'
    const compactBytes = Buffer.byteLength(compactMarker, 'utf8')
    if (compactBytes >= maxBytes) {
      return { truncated: true, output: sliceUtf8Prefix(Buffer.from(compactMarker, 'utf8'), maxBytes), totalBytes, totalLines }
    }
    const tailOnly = sliceUtf8Suffix(rawBuf, maxBytes - compactBytes)
    return { truncated: true, output: compactMarker.trimStart() + '\n' + tailOnly.slice(0, Math.max(0, tailOnly.length - 1)), totalBytes, totalLines }
  }

  const bodyBudget = maxBytes - markerBytes
  const headBudget = Math.floor(bodyBudget * headRatio)
  const tailBudget = bodyBudget - headBudget

  const head = alignHeadToNewline(sliceUtf8Prefix(rawBuf, headBudget))
  const tail = alignTailToNewline(sliceUtf8Suffix(rawBuf, tailBudget))
  const combined = `${head}${marker}${tail}`

  // 兜底硬保障：绝不超过 maxBytes
  if (Buffer.byteLength(combined, 'utf8') <= maxBytes) {
    return { truncated: true, output: combined, totalBytes, totalLines }
  }
  return {
    truncated: true,
    output: sliceUtf8Prefix(Buffer.from(combined, 'utf8'), maxBytes),
    totalBytes,
    totalLines,
  }
}
