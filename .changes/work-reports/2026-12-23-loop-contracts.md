---
type: work-report
branch: main
issues: []
created_at: 2026-12-23
status: completed
---

# Slice 1A · 最小 Loop 契约与行为测试

## Issue

无独立 issue。关联 [用户确认记录](../session-notes/2026-12-23-loop-plan-and-research.md)、[ADR-004](../adr/ADR-004-minimal-loop-and-native-thinking.md)。

## Understanding

用户确认模型支持思考模式，首版不加显式任务规划和路由，结束判断保持简单。先完成 1A 契约交付；随后用户明确授权实现，Code Gate 已通过，结果见 [1B 工作报告](2026-12-23-minimal-loop.md)。

## Investigation

- 已核对 README、架构/原则/路线图、ADR-003、活跃规划记录，以及 kernel/CLI/Recipe/Probe 代码；当前运行路径仍是 Slice 0 探针。
- 本机 pnpm 12 与 lockfile v6 不兼容，会触发自动安装；及时终止，使用 `corepack pnpm@8.15.9 install --frozen-lockfile --ignore-scripts` 成功安装锁定依赖。检查依赖与锁文件均无差异。
- 原有 3 个测试文件共 9 条通过，新增类型检查通过；没有真实供应商调用。

## Implementation

- `loop-types.ts` 定义消息、工具请求/结果、模型请求/响应、思考配置、上下文/模型/工具/轨迹端口与显式预算；不导入供应商 SDK 或 Cordis。
- `prepare / invoke` 把协议编码与发送拆开，解决先记录实际载荷后发请求的当前需求；不是为了未来通用路由引入抽象。
- `loop.ts` 只有未实现入口；未接默认 Recipe。`loop.test.ts` 以可控端口表达行为，不加入生产 FakeModel 或策略实现。
- 通过 `kernel/index.ts` 暴露契约；更新 ADR、规划、知识索引、架构/路线图与演讲稿待同步登记。

## Acceptance Criteria

- [x] 用户确认的简化范围及 AI 细化已分开记录。
- [x] 契约可编译，模块只通过公开出口相互依赖。
- [x] 原生思考、直接回答、工具配对、错误、取消、超时与预算的测试用例已写。
- [x] 原有 CLI/生命周期测试保持通过。
- [x] 用户明确要求继续实现并接当前模型（Code Gate，见会话记录）。
- [x] 后续 1B 已填实现，通过全部契约及真实工具闭环；本报告保留 1A 过程。

## Tests（1A 历史，后续以 1B 验收为准）

- `corepack pnpm@8.15.9 typecheck`：通过。
- 原有 `cli/cli.test.ts`、`plugins/probe/probe.test.ts`、`recipes/baseline/baseline.test.ts`：3 文件/9 用例通过。
- `corepack pnpm@8.15.9 exec vitest run src/kernel/loop.test.ts --reporter=json`：31 用例均失败，退出码 1，符合未实现阶段预期。27 条直接显示 Code Gate 未实现异常，4 条异步测试将该拒绝收集为观测错误后断言失败；无测试被 skip，不作为功能通过。
- 最终全套执行：40 条中原有 9 条通过、新增 31 条因未实现而失败，退出码 1；无跳过、无真实模型调用，明确不是全套通过。
- 最终类型检查、`git diff --check`、Loctek 个人记录（6 条）和 intent 检查通过；acceptance 检查 0 条。10 份文档的 59 个本地链接及新增锚点检查通过。
- 已执行 `archive.mjs . --branch main --dry-run`；预览含待 Code Gate 的活跃记录，不执行实际归档。JSON 测试临时报告已清理。
- 未运行真实模型、权限受限文件工具、JSONL 或恢复集成：对应实现尚未开始；未产生模型费用。

## Files Changed

- `src/kernel/loop-types.ts`、`src/kernel/loop.ts`、`src/kernel/loop.test.ts`、`src/kernel/index.ts`。
- `.changes/adr/ADR-004-minimal-loop-and-native-thinking.md`、本报告、会话记录及用户确认的个人关联记录。
- `docs/notes/02-loop-contracts.md`、`docs/notes/01-loop-plan-and-research.md`、`docs/notes/README.md`、`docs/ARCHITECTURE.md`、`docs/ROADMAP.md`、`slides/README.md`。

## Behavior Preserved

保留 Slice 0 双模式 CLI、appFiber 幂等销毁、REPL/EOF 清理、内核不依赖上层模块和唯一 index 出口。默认运行路径不调用未实现入口，不改旧 StopReason，不增加阶段路由、ABC 探测、反思调用或隐式数值默认值。

## Follow-ups

- 用户已明确授权并完成后续实现，原红灯转绿；当前为 54 条通过，详见 1B 报告。原 1A 记录不是现行运行状态。
- 预算字段、错误 detail、缺失用量保守停止、原生模式省略使用模型默认均为 AI 细化，不能推断已获逐字段确认。
- 真实适配器须验证思考参数与工具同时可用；JSONL、脱敏/原始与回传输出格式、恢复规则须在对应实现中落实。
- 后续用户授权的 [独立模型连通/思考检查](../test-reports/2026-12-23-model-connectivity.md) 已完成：开启 high 能返回原生推理，none 的关闭语义与预期不同；未修改 1A 核心代码，也未把该冒烟计为 Loop 用例通过。
- 简化规则接受可能消耗完整预算后才发现 ABC 绕圈的限制；未来以实验比较，不在此切片扩张。
- 回滚：删除新增 Loop 文件、ADR/契约稿与本报告，撤销 index 导出和文档入口；不影响原有 CLI。个人记录如需更正则追加 supersedes。
