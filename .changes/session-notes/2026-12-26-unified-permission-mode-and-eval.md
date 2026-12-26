# Session Note: 统一运行模式、权限模式与评测接入（微设计卡 #009）

## 决策背景
此前 Harnevo 将 `read-only`（只读探索）与 `coding`（读写与命令执行）拆分为两套独立 Recipe（`src/recipes/read-only` 与 `src/recipes/coding`），导致启动不同能力需起两个进程/端口、Web 工作台无法动态切换权限，且缺乏写/执行前的人工审批治理与对应评测基准。用户明确要求：统一这两种模式，添加权限模式，并将该能力点纳入评测体系。

## 用户决策
- 批准 **微设计卡 #009**（2026-12-26 用户明确回复“同意”）：
  1. **统一运行时**：新增统一 Recipe 装配入口，不再割裂两套进程；保留 `createReadonlyRuntime` / `createCodingRuntime` 与 `--mode read-only | coding` 向下兼容别名。
  2. **四档权限模式（`PermissionMode`）**：
     - `read-only`：仅暴露并放行 `read_only` 工具；`write` / `exec` 隐藏且中间件兜底拒绝；
     - `ask`：`read_only` 自动放行；`write` 与 `exec` 触发人工审批（支持允许一次 / 本会话放行 / 拒绝）；
     - `auto-edit`：`read_only` 与 `write` 自动放行；仅 `exec` 触发人工审批；
     - `full-auto`（兼容别名 `coding`）：工作区内全自动放行，但高危命令拦截（`BashSafetyMiddleware`）与工作区边界仍为不可关闭的硬底线。
  3. **多端接入**：CLI 支持 `--permission`（兼容 `--mode`）与 REPL `/permission` 切换及内联审批；Web 工作台支持空闲时顶栏实时切换权限模式与 SSE/POST 审批卡片交互；无交互环境（`harnevo run` / 未注入审批器的 `pnpm eval`）严格 Fail-Closed 自动拒绝。
  4. **接入评测**：在 `src/eval/` 新增权限治理评测任务集（`src/eval/tasks/permission.ts`）并支持任务声明 `permissionMode` 与可控审批策略，兼容历史 `runs/evals/` 摘要并在 Web 评测中心可视化展示。

## 实现方式
按 `AGENTS.md` §10 原则，零修改 `src/kernel/`，分 3 个原子切片落地：
1. **权限治理插件（`src/plugins/permission/`）与注册表可见性扩展**：
   - `ToolRegistry` 新增受 Cordis `effect` 管理的 `addDefinitionFilter`（仅过滤对模型可见的 `definitions`，卸载自动还原），不改动现有 7 个基础工具插件。
   - `src/plugins/permission/` 实现 `PermissionController`、四档策略判定、本会话授权表（`sessionGrants`）与 `createPermissionPlugin()`；装配顺序保证 `BashSafetyMiddleware` 永远在 `PermissionMiddleware` 之前执行，确保高危命令在任意权限档位都先被阻断，绝不弹审批或被本会话授权绕过。
2. **统一运行时（`src/recipes/unified/`）与多端接入**：
   - 新增 `createUnifiedRuntime()` 统一挂载 7 工具 + `BashSafetyMiddleware` + `PermissionPlugin`，暴露 `permissionMode`、`setPermissionMode()`、`resetSessionGrants()` 与 `approvalHandler` 注入点；按权限档位动态拼接系统提示词并计算默认预算（`ask`/`auto-edit` 预留更宽裕的审批等待窗口，仍受 `.env` 与 `options.budget` 覆盖）。
   - `src/recipes/read-only` 与 `src/recipes/coding` 保留为调用统一 Recipe 的兼容包装；`src/cli/` 支持 `--permission`、REPL `/permission` 与交互审批；`src/web/` 增加权限切换 API（运行中返回 409）、SSE `approval_required` / `approval_resolved` / `permission_changed` 事件、审批裁决 API 与前端控件。
3. **权限评测集（`src/eval/tasks/permission.ts`）**：
   - 扩展 `EvalTask` 可选字段 `permissionMode` 与 `approvalPolicy`（支持 `deny_all` / `approve_all` / 按工具或副作用定制），同时记录 `permissionMode` 到任务摘要并完全向下兼容旧 `mode`。
   - 新增 4 道覆盖 `read-only`、`ask`、`auto-edit`、`full-auto` 的种子任务与参考解，补充 `createToolBlockedGrader` / 审批断言能力。

## 替代方案（已排除）
- **在 `src/kernel/loop.ts` 内置权限逻辑**：违反 `ADR-003`“极薄不变内核”红线；通过 `ToolRegistry` 洋葱中间件 + 动态定义过滤即可完整实现。
- **始终暴露全部 7 个工具并在 `read-only` 靠拦截报错**：浪费模型上下文 Token，易诱发模型反复尝试被拒工具；改为“可见性隐藏 + 中间件 Fail-Closed 兜底”双防线。
- **删除旧 `read-only` / `coding` 入口与 `--mode` 参数**：会破坏已有单测、用户命令习惯与历史 `runs/evals/` 数据；保留兼容映射更安全。

## 已知限制
- 审批等待仍受内核单次 `toolTimeoutMs` 与总运行 `maxDurationMs` 约束（因为零修改内核）；统一 Recipe 为 `ask` / `auto-edit` 提供默认 60s `toolTimeoutMs` 缓解人工阅读时间压力，未来若需无上限审批等待，可再通过 ADR 评估内核暂停计时机制。
- 本会话授权（`allow_session`）仅存于内存，重启服务或切换权限模式时默认清空（或显式重置），不落盘持久化。

## 影响面
- 新增：`src/plugins/permission/`、`src/recipes/unified/`、`src/eval/tasks/permission.ts`。
- 调整：`src/plugins/tool-registry/`、`src/recipes/read-only/`、`src/recipes/coding/`、`src/cli/`、`src/web/`、`src/eval/`。
- 保留：`src/kernel/` 零改动；`CHK-001` 全部 Web 评测中心只读与对比契约完整保留。

## 回滚计划
移除 `src/plugins/permission/`、`src/recipes/unified/`、`src/eval/tasks/permission.ts`，还原 `tool-registry`、`recipes`、`cli`、`web`、`eval` 中与 `PermissionMode` 相关的增量改动即可回滚至原有双 Recipe 架构。
