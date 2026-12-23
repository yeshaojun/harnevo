/**
 * `recipes/baseline` 模块唯一公开出口。
 *
 * 职责：暴露 Slice 0 探针测试基线的装配工厂与配置类型。
 * 边界与依赖方向：依赖 `kernel` 与 `plugins/*` 公开出口，禁止依赖 `cli`。
 */

export { createBaselineRuntime, type BaselineRecipeOptions } from './create-baseline.js'
