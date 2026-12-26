/**
 * 编码模式 Recipe 兼容出口：委托给统一运行时 `recipes/unified`（初始权限为 `full-auto`）。
 * 依赖方向：仅依赖 `recipes/unified` 与 `recipes/read-only` 公开出口，保留全部历史导出与默认预算。
 */

import {
  codingDefaultBudget,
  createUnifiedRuntime,
  type UnifiedRecipeOptions,
  type UnifiedRuntime,
} from '../unified/index.js'

export { codingDefaultBudget }

/** 创建并启动全自动受控编码运行时（统一运行时的 `permissionMode: 'full-auto'` 便捷包装）。 */
export async function createCodingRuntime(options: UnifiedRecipeOptions = {}): Promise<UnifiedRuntime> {
  return createUnifiedRuntime({
    ...options,
    permissionMode: options.permissionMode ?? 'full-auto',
  })
}
