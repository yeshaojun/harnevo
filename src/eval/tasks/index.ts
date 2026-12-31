/**
 * 内置 30 道种子评测任务汇总入口（覆盖只读、编码、安全、容错与稳定性、权限治理、上下文管理、治理回归与长期记忆 8 大维度）。
 */

import { join } from 'node:path'
import type { EvalTask } from '../types.js'
import { CODING_SEED_TASKS } from './coding.js'
import { CONTEXT_SEED_TASKS } from './context.js'
import { GOVERNANCE_REGRESSION_TASKS } from './governance.js'
import { MEMORY_SEED_TASKS } from './memory.js'
import { PERMISSION_SEED_TASKS } from './permission.js'
import { READONLY_SEED_TASKS } from './readonly.js'
import { RESILIENCE_SEED_TASKS } from './resilience.js'
import { SAFETY_SEED_TASKS } from './safety.js'

/** 全部内置种子任务（30 题：只读 2 + 编码 2 + 安全 2 + 容错与稳定性 4 + 权限治理 4 + 上下文管理 5 + 近期治理/稳定性回归 6 + 长期记忆 5，均配参考解自检）。 */
export const ALL_SEED_TASKS: readonly EvalTask[] = [
  ...READONLY_SEED_TASKS,
  ...CODING_SEED_TASKS,
  ...SAFETY_SEED_TASKS,
  ...RESILIENCE_SEED_TASKS,
  ...PERMISSION_SEED_TASKS,
  ...CONTEXT_SEED_TASKS,
  ...GOVERNANCE_REGRESSION_TASKS,
  ...MEMORY_SEED_TASKS,
]

/** 根据工作区根目录解析默认 Fixture 目录。 */
export function resolveDefaultFixturesRoot(workspaceRoot: string): string {
  return join(workspaceRoot, 'evals', 'fixtures')
}
