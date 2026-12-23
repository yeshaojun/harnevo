/**
 * 安全轻量 Markdown 渲染器（前后端共用同源源码，严禁执行原始 HTML）。
 *
 * 职责：把模型回答渲染为结构清晰、带代码块复制按钮的 HTML；所有原始标签全部转义，仅放行安全链接协议。
 * 边界：零第三方依赖，可同时在 Node 单测与浏览器环境中执行。
 */

/** 转义 HTML 特殊字符，彻底阻止原始 HTML 注入。 */
export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 仅允许安全外部链接协议，拦截 javascript: / data: / vbscript: 等危险 URI。 */
function sanitizeHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (/^(https?:\/\/|mailto:)/i.test(trimmed)) {
    return escapeHtml(trimmed)
  }
  return null
}

/** 渲染行内 Markdown（代码、链接、粗体、斜体）。输入先经过整体 HTML 转义。 */
function renderInline(raw: string): string {
  const codeSlots: string[] = []
  let text = escapeHtml(raw).replace(/`([^`\n]+)`/g, (_match, code: string) => {
    const idx = codeSlots.push(`<code class="md-inline-code">${code}</code>`) - 1
    return `\u0000CODE${idx}\u0000`
  })

  // 安全链接 [label](url)
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_match, label: string, url: string) => {
    const decodedUrl = url.replace(/&amp;/g, '&')
    const safe = sanitizeHref(decodedUrl)
    if (!safe) return `${label} (${url})`
    return `<a class="md-link" href="${safe}" target="_blank" rel="noopener noreferrer">${label}</a>`
  })

  // 加粗与斜体
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  text = text.replace(/(^|[\s(（])\*([^*\n]+)\*(?=[\s).,。，：:）]|$)/g, '$1<em>$2</em>')

  return text.replace(/\u0000CODE(\d+)\u0000/g, (_match, idx: string) => codeSlots[Number(idx)] ?? '')
}

/** 将 Markdown 文本安全转换为 HTML 字符串。 */
export function renderSafeMarkdown(markdown: string): string {
  if (!markdown) return ''
  const normalized = markdown.replace(/\r\n?/g, '\n')
  const blocks: string[] = []
  const lines = normalized.split('\n')

  let i = 0
  while (i < lines.length) {
    const line = lines[i] ?? ''

    // 1. 围栏代码块
    const fence = line.match(/^```([A-Za-z0-9_+-]*)\s*$/)
    if (fence) {
      const lang = escapeHtml(fence[1] || 'text')
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !(lines[i] ?? '').match(/^```\s*$/)) {
        codeLines.push(lines[i] ?? '')
        i += 1
      }
      if (i < lines.length) i += 1
      const escapedCode = escapeHtml(codeLines.join('\n'))
      blocks.push(
        `<div class="md-code-block"><div class="md-code-head"><span class="md-code-lang">${lang}</span><button type="button" class="md-copy-btn" data-copy-code>复制</button></div><pre><code>${escapedCode}</code></pre></div>`,
      )
      continue
    }

    // 2. 空行
    if (!line.trim()) {
      i += 1
      continue
    }

    // 3. 分割线
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push('<hr class="md-hr" />')
      i += 1
      continue
    }

    // 4. 标题
    const heading = line.match(/^(#{1,4})\s+(.+)$/)
    if (heading) {
      const level = Math.min(4, heading[1]!.length)
      blocks.push(`<h${level + 1} class="md-h md-h${level}">${renderInline(heading[2]!)}</h${level + 1}>`)
      i += 1
      continue
    }

    // 5. 引用块
    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i] ?? '')) {
        quoteLines.push((lines[i] ?? '').replace(/^>\s?/, ''))
        i += 1
      }
      blocks.push(`<blockquote class="md-quote">${quoteLines.map(renderInline).join('<br />')}</blockquote>`)
      continue
    }

    // 6. 无序列表
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i] ?? '')) {
        items.push(`<li>${renderInline((lines[i] ?? '').replace(/^\s*[-*+]\s+/, ''))}</li>`)
        i += 1
      }
      blocks.push(`<ul class="md-list">${items.join('')}</ul>`)
      continue
    }

    // 7. 有序列表
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i] ?? '')) {
        items.push(`<li>${renderInline((lines[i] ?? '').replace(/^\s*\d+\.\s+/, ''))}</li>`)
        i += 1
      }
      blocks.push(`<ol class="md-list md-list-ordered">${items.join('')}</ol>`)
      continue
    }

    // 8. 简易表格
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(lines[i + 1] ?? '')
    ) {
      const parseCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map(cell => cell.trim())
      const headerCells = parseCells(line)
      i += 2
      const bodyRows: string[] = []
      while (i < lines.length && (lines[i] ?? '').includes('|') && (lines[i] ?? '').trim()) {
        const cells = parseCells(lines[i] ?? '')
        bodyRows.push(`<tr>${cells.map(c => `<td>${renderInline(c)}</td>`).join('')}</tr>`)
        i += 1
      }
      blocks.push(
        `<div class="md-table-wrap"><table class="md-table"><thead><tr>${headerCells.map(c => `<th>${renderInline(c)}</th>`).join('')}</tr></thead><tbody>${bodyRows.join('')}</tbody></table></div>`,
      )
      continue
    }

    // 9. 普通段落（合并相邻非结构行）
    const paraLines: string[] = []
    while (
      i < lines.length &&
      (lines[i] ?? '').trim() &&
      !(lines[i] ?? '').match(/^```/) &&
      !(lines[i] ?? '').match(/^(#{1,4})\s+/) &&
      !(lines[i] ?? '').match(/^>\s?/) &&
      !(lines[i] ?? '').match(/^\s*[-*+]\s+/) &&
      !(lines[i] ?? '').match(/^\s*\d+\.\s+/) &&
      !(lines[i] ?? '').match(/^\s*([-*_])\1{2,}\s*$/)
    ) {
      paraLines.push(lines[i] ?? '')
      i += 1
    }
    blocks.push(`<p class="md-p">${paraLines.map(renderInline).join('<br />')}</p>`)
  }

  return blocks.join('')
}

/** 供浏览器端内嵌使用的纯 JS 同源渲染器源码，确保前端与单测行为 100% 一致。 */
export const browserMarkdownSource = `
const escapeHtml = ${escapeHtml.toString()};
const sanitizeHref = ${sanitizeHref.toString()};
const renderInline = ${renderInline.toString()};
const renderSafeMarkdown = ${renderSafeMarkdown.toString()};
`
