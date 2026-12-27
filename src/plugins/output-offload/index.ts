/**
 * 大工具输出头尾保留与 Artifact 卸载插件（plugins/output-offload）唯一公开出口。
 *
 * 职责：向 `ctx.tools` 注册延迟激活的 `read_artifact` 工具，并挂载头尾保留 + 脱敏落盘洋葱中间件；
 * Fiber 卸载时自动反注册工具与摘除中间件，内核与既有工具零改动。
 * 边界与依赖方向：依赖 `cordis` 与 `plugins/tool-registry` 公开出口。
 */

import type { Component, Context } from 'cordis'
import { OutputArtifactStore } from './artifact-store.js'
import { createOutputOffloadMiddleware } from './middleware.js'
import { createReadArtifactTool } from './read-artifact-tool.js'
import type { OutputOffloadOptions } from './types.js'

export { ARTIFACT_ID_PATTERN, OutputArtifactStore, type ReadArtifactWindowResult } from './artifact-store.js'
export { createOutputOffloadMiddleware } from './middleware.js'
export { createReadArtifactTool, type ReadArtifactArgs } from './read-artifact-tool.js'
export { countLines, truncateHeadTailUtf8 } from './truncator.js'
export type { OffloadedArtifactMeta, OutputOffloadEvent, OutputOffloadOptions } from './types.js'

/**
 * 创建大工具输出卸载 Cordis 插件：
 * - 默认 `read_artifact` 处于 `deferred` 状态（0 Token 占用）；
 * - 首次发生大输出卸载时自动调用 `ctx.tools.activate('read_artifact')` 暴露检索能力。
 */
export function createOutputOffloadPlugin(options: OutputOffloadOptions): Component.Object<void> {
  return {
    name: 'plugin-output-offload',
    inject: ['tools'],
    apply(ctx: Context) {
      const store = new OutputArtifactStore(options.artifactsDirectory, options.maxArtifactBytes)
      ctx.tools.register(createReadArtifactTool(store))
      ctx.tools.useMiddleware(
        createOutputOffloadMiddleware(store, {
          thresholdBytes: options.thresholdBytes,
          headRatio: options.headRatio,
          onOffload: options.onOffload,
          onArtifactReady: () => {
            ctx.tools.activate('read_artifact')
          },
        }),
      )
    },
  }
}
