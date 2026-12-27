/**
 * 大工具输出头尾保留与 Artifact 卸载洋葱中间件。
 *
 * 职责：拦截超过 `maxOutputBytes`（或自定义阈值）的工具输出，先脱敏并原子落盘为 Artifact，
 * 按需激活延迟工具 `read_artifact`，再用头 35% + 卸载指针 + 尾 65% 替换回传给模型的正文，
 * 避免传统纯头部截断丢失测试/构建末尾的关键报错堆栈。
 */

import type { ToolMiddleware } from '../tool-registry/index.js'
import type { OutputArtifactStore } from './artifact-store.js'
import { truncateHeadTailUtf8 } from './truncator.js'
import type { OutputOffloadOptions } from './types.js'

/** 创建大工具输出卸载与头尾保留洋葱中间件。 */
export function createOutputOffloadMiddleware(
  store: OutputArtifactStore,
  options: Pick<OutputOffloadOptions, 'thresholdBytes' | 'headRatio' | 'onOffload'> & {
    readonly onArtifactReady?: () => void
  } = {},
): ToolMiddleware {
  return async (ctx, next) => {
    const outcome = await next()
    if (ctx.tool.name === 'read_artifact') {
      return outcome
    }

    const threshold =
      options.thresholdBytes !== undefined
        ? Math.min(options.thresholdBytes, ctx.exec.maxOutputBytes)
        : ctx.exec.maxOutputBytes
    const outputBytes = Buffer.byteLength(outcome.output, 'utf8')
    if (outputBytes <= threshold) {
      return outcome
    }

    // Why: 落盘前必须先用运行时 redactText 脱敏，确保 runs/artifacts/ 中绝不留存 API Key 或凭证原文。
    const redactedFull = ctx.exec.redactText(outcome.rawOutput ?? outcome.output)
    let artifactId: string | undefined
    let persisted = false
    try {
      const meta = await store.save({
        toolName: ctx.tool.name,
        callId: ctx.call.id,
        redactedContent: redactedFull,
      })
      artifactId = meta.artifactId
      persisted = true
      options.onArtifactReady?.()
    } catch {
      // Fail-Safe: 磁盘写入失败时不炸毁工具执行结果，优雅退化为纯头尾保留截断
      persisted = false
    }

    const truncated = truncateHeadTailUtf8(redactedFull, ctx.exec.maxOutputBytes, {
      headRatio: options.headRatio,
      ...(artifactId ? { artifactId } : {}),
    })

    options.onOffload?.({
      ...(artifactId ? { artifactId } : {}),
      toolName: ctx.tool.name,
      callId: ctx.call.id,
      originalBytes: outputBytes,
      returnedBytes: Buffer.byteLength(truncated.output, 'utf8'),
      totalLines: truncated.totalLines,
      persisted,
    })

    return {
      status: outcome.status,
      output: truncated.output,
      rawOutput: redactedFull,
    }
  }
}
