/**
 * `plugins/probe` 模块唯一公开出口。
 *
 * 职责：提供 Slice 0 阶段的 Cordis 生命周期验证服务与示例依赖插件。
 * 边界与依赖方向：仅依赖 `cordis`，不依赖 `recipes/` 或 `cli/`。
 */

export { ProbeService, type ProbeHandler, type ProbeServiceConfig } from './service.js'
export { echoProbePlugin } from './echo-plugin.js'
