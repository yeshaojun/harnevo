# Session Note: 长期记忆专项评测集（Group H · 5 题）与 CHK-002 检查点

## 决策背景

用户核查仓库中针对长期记忆模块的评测与检查项覆盖情况：实验 001 与 15 条 Vitest 单测已就绪，但主干 `src/eval/` 评测中心与 `.changes/qa/checkpoints/` 均未纳入长期记忆。用户确认两项一起补齐。

## 用户决策

1. 正式写入 `CHK-002`（`.changes/qa/checkpoints/chk-002-长期记忆双路径引擎与-web-白盒记忆面板.md`），纳入提交前 `match-checks.mjs` 自动守护；
2. 在主干 `src/eval/` 评测中心新增 `memory` 专项种子评测集（Group H，5 题，总内置任务 25 → 30 题），并为 `pnpm eval` 新增 `--memory off|fast|auto|mind` 参数支持 A/B 对比，并真实运行 `off` vs `auto` 落盘到 `runs/evals/`。

## 实现方式

- `CHK-002`：使用 `node tools/loctek/record-checkpoint.mjs` 登记 5 条 `[API]/[UI]/[ACTION]` 检查项，绑定 `src/plugins/memory-core/**`、`src/plugins/memory-mindmem/**`、`src/recipes/unified/**`、`src/web/**`。
- `src/recipes/unified/index.ts`：为 `UnifiedMemoryOptions` 新增可选 `directory?: string`，支持评测 Trial 独占隔离记忆目录而不干扰 `trialsTraceDir` 轨迹落盘。
- `src/eval/types.ts` & `src/eval/runner.ts`：新增 `EvalMemorySeed` 与 `EvalTask.memoryMode/memorySeed`，每个带记忆夹具的 Trial 在独立临时目录预置 `episodes.jsonl` 与 `mind-state.json`（关闭评测期后台巩固防竞态），结束自动清理。
- `src/eval/cli.ts`：新增 `--memory off|fast|auto|mind` 覆盖参数，支持在 Web 评测中心直接做双版本 A/B 对比。
- `src/eval/tasks/memory.ts` & `src/eval/tasks/index.ts`：新增 5 道带参考解与确定性 Grader 的记忆专项题（快路径 DDL 红线、隐式回指自动升档 Mind 溯源补丁号 `TZ-PATCH-307`、时效更迭 Valkey 8.0/120ms、高压冲突情境 `RUNBOOK-PAY-09`、防过度联想校准 HTTP/3）。

## 替代方案（已排除）

- **复用 `trialsTraceDir/memory/` 存放评测记忆**：同一次运行中不同 Trial 共享 `trialsTraceDir`，会导致跨题串记忆；改为每个 Trial 独立 `tmpdir` 并在 `finally` 中回收，完全隔离且零污染工作区。

## 已知限制

- 5 道题使用确定性 Code-based Grader（保证 CI/Web 评测零额外 Judge 费用与高复现性），侧重可客观核验的约束与溯源编号；更微妙的开放式情感陪伴对比仍由 `experiments/001-memory-profile-vs-mindmem/` 承载。

## 影响面

- 新增：`.changes/qa/checkpoints/chk-002-长期记忆双路径引擎与-web-白盒记忆面板.md`、`src/eval/tasks/memory.ts`。
- 修改：`src/recipes/unified/index.ts`、`src/eval/types.ts`、`src/eval/runner.ts`、`src/eval/cli.ts`、`src/eval/tasks/index.ts`、`src/eval/eval.test.ts`。

## 回滚计划

删除 `src/eval/tasks/memory.ts` 与 `CHK-002` 并恢复 `src/eval/` 对应字段即可回滚至 25 题种子集。
