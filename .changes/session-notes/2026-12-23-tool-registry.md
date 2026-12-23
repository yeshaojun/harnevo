# Session Note: Tool Registry 动态工具注册与路由层

## 决策背景

最小只读 Loop 和本地 Web 工作台已跑通，但此前 `src/plugins/tools-readonly/index.ts` 把 `ctx.tools` 槽位与单个 `read_file` 工具硬编码耦合在一起，无法动态挂载/卸载新工具，也缺乏统一路由、中间件拦截与元数据治理。用户明确要求“做专门的工具注册层，来实现动态加载和路由”，并参考顶级 Agent Harness（Claude Code / Codex CLI / OpenCode）的最佳实践确定骨架。

## 用户决策

- 2026-12-23 22:18 用户回复“同意，帮我实现”，明确确认采用推荐方案：
  - **独立目录拆分**：新增 `src/plugins/tool-registry/`（统一 `ctx.tools` 注册与路由服务）和 `src/plugins/tool-read-file/`（首个独立可插拔工具插件），下线旧的独占式 `src/plugins/tools-readonly/`。
  - **顶级骨架 + 极简克制**：工具采用自描述 `ToolSpec` 契约（`source`、`sideEffect`、`idempotent`、`visibility`、`validate?`、`isConcurrencySafe?`、`execute`），基于 Cordis v4 `this.ctx.effect()` 实现插件挂载自动注册、卸载自动回收，支持洋葱模型中间件（`useMiddleware`）及统一出口脱敏/UTF-8 裁剪兜底；暂缓 `tool_search` 实现、并行调度器、审批 UI 与大输出落盘 Offload。
  - **内核零改动**：`ToolRegistry` 直接实现现有 `kernel` 的 `ToolRuntime` 契约，不改主循环。
  - **交付节奏**：一次性完成契约、行为测试、实现、接入 `recipes/read-only` 并全绿验证。

## 实现方式

1. **`src/plugins/tool-registry/`（唯一公开出口 `index.ts`）**：
   - `types.ts`：定义 `ToolSpec`、`ToolSideEffect`、`ToolSource`、`ToolVisibility`、`ToolValidationResult`、`ToolMiddleware`、`ToolRegistryOptions` 等完整契约。
   - `registry.ts`：`ToolRegistry` 继承 Cordis `Service` 挂载 `ctx.tools` 并实现 `ToolRuntime`；通过 `this.ctx.effect()` 绑定 `register()` 与 `useMiddleware()` 到调用方 Fiber 生命周期；提供 `activate/deactivate`（预留延迟加载工具显隐控制）、`isConcurrencySafe(call)`（按实际入参 Fail-Closed 判定）与统一 `execute` 路由管线（取消检查 → 路由 → 参数校验 → 中间件链 → 执行 → 异常兜底 → 脱敏与 UTF-8 截断）。
2. **`src/plugins/tool-read-file/`（唯一公开出口 `index.ts`）**：
   - 抽离原 `read_file` 为标准 `ToolSpec` 与 Cordis 插件工厂 `createReadFilePlugin`（`inject: ['tools']`），完整保留工作区路径校验、符号链接防逃逸、隐藏/敏感路径拦截、64 KiB 读取上限与二进制文件拒绝。
3. **`src/recipes/read-only/index.ts`**：
   - 改为组合挂载 `ToolRegistry` 与 `createReadFilePlugin`，不修改外层 CLI/Web 或内核调用契约。

## 替代方案（已排除）

- 仅做最简 `Map<name, fn>` 注册表：缺少元数据、动态并发安全判定与中间件挂点，后续加 `edit`/`bash`/审批/MCP 时需要返工破坏接口。
- 保留 `tools-readonly` 目录原地改造：目录名仍绑定只读集合，不利于后续并列增加 `tool-edit`、`tool-write`、`tool-bash` 等独立插件。
- 本轮同时实现 `tool_search`、并行执行器与人工审批 UI：超出当前最小注册层范围，先留好契约口子，等工具数量增长后按需叠加。

## 已知限制

- 当前仅装配 `read_file` 单个内置只读工具，尚未新增写/命令工具；内核仍按串行派发 `toolCalls`（已通过 `isConcurrencySafe(call)` 做好阶段 2 并行调度的元数据准备）。
- `visibility: 'deferred'` 已支持注册与手动 `activate/deactivate`，但配套的 `tool_search` 检索工具尚未实现。
- 输出超限时目前为 UTF-8 裁剪并保留受限 `rawOutput` 进脱敏轨迹，尚未实现临时文件 Offload 卸载。

## 影响面

新增 `src/plugins/tool-registry/`、`src/plugins/tool-read-file/`；下线 `src/plugins/tools-readonly/`；更新 `src/recipes/read-only/index.ts` 及相关文档；`src/kernel/`、`src/cli/`、`src/web/` 零业务改动。

## 回滚计划

按 git commit 回退即可恢复旧 `src/plugins/tools-readonly/index.ts` 与 `src/recipes/read-only/index.ts` 的直连装配，不影响已有 `.env`、`runs/*.jsonl` 和全局 CLI。

## 本轮验证与交付边界

- `corepack pnpm@8.15.9 typecheck` 通过（零报错）。
- `corepack pnpm@8.15.9 test` 通过（8 个测试文件，68 条用例全绿，含 6 条 `tool-registry` 契约/中间件/并发评估/延迟可见性/脱敏裁剪测试与 1 条 `tool-read-file` 插件安全边界测试，原有 61 条测试零回归）。
- `corepack pnpm@8.15.9 build` 通过，全局 `harnevo` 入口已同步至最新构建产物。
