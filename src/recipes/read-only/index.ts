/**
 * 只读问答 Recipe 兼容出口：委托给统一运行时 `recipes/unified`（初始权限为 `read-only`）。
 * 依赖方向：仅依赖 `recipes/unified` 与本地 `config.ts`，保留全部历史导出类型与行为契约。
 */

import {
  createUnifiedRuntime,
  type HarnessMode,
  type UnifiedRecipeOptions,
  type UnifiedRunOptions,
  type UnifiedRuntime,
} from '../unified/index.js'

export { defaultBudget, loadConfig as loadReadonlyConfig, type ReadonlyConfig } from './config.js'
export type { HarnessMode }
export type ReadonlyRecipeOptions = UnifiedRecipeOptions
export type ReadonlyRunOptions = UnifiedRunOptions
export type ReadonlyRuntime = UnifiedRuntime

/** 创建并启动兼容只读包装运行时（委托至统一运行时的 `ask` 权限且默认无审批器 Fail-Closed）。 */
export async function createReadonlyRuntime(options: ReadonlyRecipeOptions = {}): Promise<ReadonlyRuntime> {
  return createUnifiedRuntime({
    ...options,
    permissionMode: options.permissionMode ?? 'ask',
  })
}
