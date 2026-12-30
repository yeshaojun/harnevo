/**
 * 传统分层画像记忆插件（plugins/memory-profile）唯一公开出口。
 *
 * 职责：对外暴露基于四层用户画像 + 周期性巩固 + 被动 Top-K 检索的传统记忆方案，作为对照基线。
 * 边界与依赖方向：仅依赖 `kernel`、`memory-core` 公开出口与 Node 标准库。
 */

export {
  createEmptyLayeredProfile,
  formatLayeredProfileMarkdown,
  type LayeredProfileMemoryOptions,
  type LayeredUserProfile,
  type ProfileLayerKey,
} from './types.js'
export {
  consolidateLayeredProfile,
  type ProfileConsolidationOutput,
} from './consolidator.js'
export { LayeredProfileMemoryProvider } from './provider.js'
