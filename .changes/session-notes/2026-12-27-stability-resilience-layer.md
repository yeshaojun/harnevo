# Session Note: 稳定性与容错层（微设计卡 #013）

## 决策背景
在完成工具治理、四档权限、上下文管理、流式输出与会话持久化后，从成熟 Agent Harness 视角盘点发现最紧迫的工程短板集中在「稳定性与容错层」：
1. 模型调用零自动重试，单次 `429/5xx` 或网络瞬断直接中断整轮任务，缺少结构化错误分类、`Retry-After` 支持、`cachedInputTokens` 观测，以及上下文溢出（400/413）时的响应式自救；
2. 架构规划的 `LoopHooks` 尚未接入内核，缺少 Doom Loop（重复报错、重复无进展、A-B 乒乓）检测与处置机制，容易在无效尝试上空烧全部步数预算；
3. 超大工具输出目前仅做纯头部截断，常丢失测试/构建日志末尾的关键堆栈与错误总结，且丢弃后模型无法按需查阅完整输出。

## 用户决策
- 批准 **微设计卡 #013**（2026-12-27 用户确认全部 3 项推荐旋钮）：
  1. **推进范围与方式**：连续完成 S1（模型弹性与缓存观测）→ S2（受控 `LoopHooks` + Doom Loop 三阶梯守卫）→ S3（大输出头尾保留与 Artifact 卸载）并统一回归验证。
  2. **S3 大工具输出卸载方案**：脱敏落盘到 `runs/artifacts/<artifactId>.txt`（`0o600`），并注册 `visibility: 'deferred'` 的 `read_artifact` 只读检索工具，在首次触发卸载时自动 `activate()`（零污染工作区 Git、平时 0 Token 占用、不放宽 `workspace-guard` 对 `runs/` 的隔离）。
  3. **S1 溢出恢复 & S2 Doom Loop 第 3 阶终态**：上下文超长错误允许自动触发至多 1 次强制压缩再重试（带熔断防循环）；Doom Loop 第 3 阶先触发 1 次无工具优雅收尾总结再终止，以 `detail: 'doom_loop_detected'` 清晰留痕。

## 实现方式
- **S1 模型弹性与缓存观测**：
  - `src/kernel/loop-types.ts`：`ModelUsage` 增加可选 `cachedInputTokens?: number`；`ContextInput` 增加可选 `forceCompact?: boolean`；`ModelAdapter` / `PreparedModelCall` 错误支持结构化分类（`ModelError`）；`LoopTraceRecord` 增加可选 `hook_event` 记录（或模型重试/钩子观测事件）。
  - `src/plugins/model-openai-chat/`：解析 `usage.prompt_tokens_details.cached_tokens`、`Retry-After` 响应头及错误体（识别 `context_length_exceeded` / 413 / 429 / 5xx / 网络瞬断 / 401/403），区分「已推送流式正文后断流（绝不重发）」与「首字节前断流（可安全重试）」。
  - `src/plugins/model-resilience/`：新增独立装饰器与分类重试策略（Full-Jitter 指数退避、遵守 `Retry-After` 与 `AbortSignal`/`modelTimeoutMs` 硬约束、最多 3 次重试），内核支持遇 `context_length` 错误时至多触发 1 次 `forceCompact: true` 响应式压缩重试。
- **S2 受控 `LoopHooks` + Doom Loop 三阶梯守卫**：
  - `src/kernel/loop-types.ts` & `src/kernel/loop.ts`：开放极薄、可选、受控 `LoopHooks`（`beforeModel` / `beforeTool` / `afterTool`），支持 `injectReminder`、`blockTool`、`forceWrapUp` / `abortLoop`，绝不绕过预算熔断、取消传播与工具配对不变量；Hook 异常隔离。
  - `src/plugins/doom-loop/`：借鉴 OpenHands `StuckDetector`，基于 Canonical 参数指纹与 20 步滑窗识别重复报错、重复无进展、A-B 乒乓 3 类模式，执行 **Nudge → Block → WrapUp & Stop** 三阶梯处置，豁免合法翻页与有效状态推进。
- **S3 大输出头尾保留 + Artifact 卸载**：
  - `src/plugins/output-offload/`：作为 `ToolRegistry` 洋葱中间件挂载（内核零改动），超限时采用头 35% + 省略提示 + 尾 65%（UTF-8 边界安全），先脱敏再原子落盘至 `runs/artifacts/<id>.txt`，并自动激活 `deferred` 工具 `read_artifact`（支持 `offset/limit` 分页与 `query` 关键词过滤，严格校验 `artifactId` 防路径穿越）。
- **统一装配与 Eval**：
  - `src/recipes/unified/` 默认接入 S1/S2/S3（均可通过选项关闭用于 A/B 实验对照），保留 `recipes/read-only` 基线零破坏；
  - `src/eval/tasks/resilience.ts` 扩充稳定性与容错基准题（含参考解自检）。

## 替代方案（已排除）
- **仅改头尾截断不落盘**：模型无法在需要时进一步查阅中间堆栈或完整日志。
- **卸载到工作区目录并放宽 `read_file` 守卫**：会污染用户 Git 工作区，或削弱 `workspace-guard` 对 `runs/` 的安全边界。
- **对已下发流式文本的中途断流静默重试**：会导致终端/Web 重复吐字且无法准确核算服务端已计费 Token。
- **Doom Loop 首次重复即硬终止**：容易对偶发合理复查误杀，改为 Nudge → Block → WrapUp & Stop 三阶梯。

## 已知限制
- 本切片聚焦单模型弹性与核心循环容错，多供应商协议（Anthropic Messages / OpenAI Responses）与 OS 级沙箱留待后续独立切片。
- `runs/artifacts/` 默认随运行留存（带 `0o600` 权限与脱敏），暂不引入后台定时 GC 清理进程。

## 影响面
- 新增：`src/plugins/model-resilience/`、`src/plugins/doom-loop/`、`src/plugins/output-offload/`。
- 修改：`src/kernel/`、`src/plugins/model-openai-chat/`、`src/plugins/context-managed/`、`src/recipes/unified/`、`src/eval/`、`src/web/`（兼容展示缓存与容错事件）。
- 保留：`src/plugins/context-basic/`、`src/recipes/read-only/` 与 `CHK-001` 全部既有行为与契约。

## 回滚计划
`createUnifiedRuntime` 为 S1/S2/S3 提供显式配置开关，可一键关闭退回基线；如需彻底移除，删除三个新插件目录并还原内核增量即可。
