---
type: session-note
branch: main
issues: []
created_at: 2026-12-22
---

# Session Note: Slice 0 · CLI 运行环境、模块骨架与阶段 0 选型确认

## 决策背景

完成架构蓝图与人机把控闸门后，用户希望先搭建可运行的 CLI 运行环境，避免后续写了 Harness 架构却没有地方运行与观测。本轮按 `AGENTS.md` §10 先出《微设计卡 #001》由用户拍板，再落地 Slice 0 脚手架与冒烟验证。

## 用户决策

用户原话：
- “下一步，先做阶段0（loop)或者是先把CLI运行环境先搭起来，不然写了harness架构，没有地方运行”
- “按推荐的来，轨迹我希望有个可视化的页面，初期可以先落盘”

| 条目 | 参与者 | 提出者（人/AI） | 决策人 | 确认状态 | 来源与证据 |
| --- | --- | --- | --- | --- | --- |
| 阶段 0 选型全部采纳推荐项（1A `pnpm + tsx + vitest`、2A 零外部依赖双模式 CLI、3A 只读仓库问答助手 + Slice 1 `FakeModel` / Slice 2 OpenAI 兼容协议、4A `runs/<timestamp>-<roundId>.jsonl` 落盘） | 当前会话用户、当前助手 | 助手提供微设计卡选项，用户确认采纳推荐项 | 当前会话用户（真实身份未知） | 已确认 | 本节所引用户原话（“按推荐的来”） |
| 轨迹可观测形态：初期先落盘 JSONL，随后需要配套独立可视化页面 | 当前会话用户 | 人 | 当前会话用户（真实身份未知） | 已确认 | 本节所引用户原话（“轨迹我希望有个可视化的页面，初期可以先落盘”） |
| Slice 0 具体代码组织细节（`cordis@4.0.0-rc.16` 使用 `ctx.use()` / `this.ctx.effect()` / `appFiber` 包装卸载、`tsconfig` 显式声明 `types: ["node"]`、CLI 剥离前置 `--`） | 当前助手 | AI | 未单独逐项确认 | 助手实现默认假设（已于交付汇报披露） | 本次代码改动与单测验证 |

## 实现方式

1. **工程脚手架**：新增 `package.json`、`tsconfig.json`、`vitest.config.ts`、`.env.example`、`pnpm-lock.yaml`，安装 `cordis@4.0.0-rc.16` 及 `typescript@7.1.2`、`tsx`、`vitest`、`@types/node`。
2. **按方案 B 物理模块拆分**（每模块独立目录 + 唯一 `index.ts` 出口 + 职责头与中文 JSDoc 注释）：
   - `src/kernel/`：最小领域契约占位（`StopReason`、`RuntimeStatus`、`RunResult`、`HarnessRuntime`），零外部依赖。
   - `src/plugins/probe/`：Cordis v4 探针服务 `ProbeService` 与依赖插件 `echoProbePlugin`，实测验证 `inject: ['probe']` 依赖门控、Cordis v4 traceable Proxy 下的 `this.ctx.effect()` 自动回收与上游卸载级联回滚。
   - `src/recipes/baseline/`：装配基线运行时 `createBaselineRuntime()`；将插件树包裹在子组件 `appFiber` 中，确保 `dispose()` 真正进入 `DISPOSED`（而非触发 Cordis v4 `root.fiber.dispose()` 的重启语义）。
   - `src/cli/`：零依赖双模式 CLI（`pnpm dev -- run "<prompt>"` 单次模式 + `pnpm dev` 交互式 REPL），支持 `SIGINT` 优雅退出与资源回收。
3. **行为测试**：3 个测试文件共 8 条用例覆盖插件生命周期门控与回收、基线幂等销毁与取消信号、CLI 参数解析与单次/REPL 运行。

## 替代方案（已排除）

- **使用 `node:test` 替代 `vitest`**（微设计卡 1B）：用户选择前端更熟悉的 `vitest`（1A）。
- **引入 `commander` / `ink` 构建重型 CLI**（微设计卡 2C）：初期优先零依赖轻量双模式，把复杂度留给 Harness 核心机制。
- **直接用 `root.fiber.dispose()` 销毁整个上下文**：经核查 `cordis@4.0.0-rc.16` 源码，根 Fiber 的 `dispose()` 语义是重启根 Fiber；改为包裹子组件 `appFiber` 并调用 `appFiber.dispose()` 彻底销毁。

## 已知限制

- Slice 0 仅搭通 TS + Cordis 运行环境与 CLI 壳子，**尚未实现 Main Loop、真实模型适配器、工具执行或 JSONL 轨迹写入**。
- `ProbeService` 与 `echoProbePlugin` 是脚手架验证用探针，待 Slice 1 引入真实内核与槽位后再演进或清理。
- 轨迹可视化页面已记录为明确需求，排在 Slice 1 跑通三层 JSONL 落盘之后立项设计。
- `cordis` 当前最新 npm 版本为 `4.0.0-rc.16`（候选版），后续若升级正式版需复跑契约测试。

## 影响面

- 新增：`package.json`、`pnpm-lock.yaml`、`tsconfig.json`、`vitest.config.ts`、`.env.example`、`src/kernel/*`、`src/plugins/probe/*`、`src/recipes/baseline/*`、`src/cli/*`、本 session note。
- 修改：`AGENTS.md`（§1 现状）、`README.md`（状态与启动命令）、`docs/PROJECT.md`、`docs/ROADMAP.md`、`docs/ARCHITECTURE.md`（轨迹可视化页面方向）。

## 回滚计划

删除上述新增的工程配置与 `src/` 目录，还原文档状态同步改动即可回到纯文档阶段 0 状态。

## 关联文件

- [package.json](../../package.json)
- [src/kernel/index.ts](../../src/kernel/index.ts)
- [src/plugins/probe/index.ts](../../src/plugins/probe/index.ts)
- [src/recipes/baseline/index.ts](../../src/recipes/baseline/index.ts)
- [src/cli/index.ts](../../src/cli/index.ts)
- [ADR-003](../adr/ADR-003-ts-cordis-trajectory-and-hitl-gate.md)
