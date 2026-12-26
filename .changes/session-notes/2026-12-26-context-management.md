# Session Note: 完整上下文管理体系（微设计卡 #010）

## 决策背景
在真实轨迹 `#46ac6aae` 中暴露了多步工具探索的典型上下文膨胀问题：`grep` 一次输出 7.9 KiB 长行、忘开正则空跑 1 步、历史 `tool_result` 每步原样重发导致累计 Input Token 呈 $O(N^2)$ 增长，6 步即触发 `read-only` 20k `token_budget` 硬断电且无最终总结。同时多轮会话持续增长时，现有 `BasicContext` 会在超过 128 KiB 时直接抛出 `context_too_large`。用户决定构建完整的上下文管理体系并同步接入评测。

## 用户决策
- 批准 **微设计卡 #010**（2026-12-26 用户在 4 个设计旋钮上全部确认推荐方案）：
  1. **建设范围**：完整四层阶梯体系（按 C1/C2/C3 切片渐进交付）：
     - 层 1：工具源头塑形（`grep` 单行截断与正则纠偏提示 + 大工具输出截断/摘要）；
     - 层 2：L1 Micro-Compaction（零模型调用，保留最近 K 步工具原文，折叠更早的大型 `tool_result` 并严格守住配对不变量）；
     - 层 3：L2 语义摘要 Compaction（水位越线时调用模型生成结构化摘要，带前缀缓存防重复调用、覆盖单轮长探索与跨轮多轮会话）；
     - 层 4：白盒观测（上下文水位、压缩档位与节省字节接入 Web 轨迹/状态面板）+ Context 专项 Eval 与 A/B 对比。
  2. **基线与启用策略**：保留 `context-basic` 作为对照基线，`context-managed` 设为统一运行时默认策略；支持 `--context basic|managed` 与 `pnpm eval --context basic|managed` 一键对比。
  3. **L2 摘要模型与降级**：复用当前主模型 + 前缀缓存 + 摘要失败/超时自动降级回确定性滑窗裁剪（Fail-Safe，零额外 `.env` 配置）。
  4. **优雅收尾与预算调优**：将 `read-only` 默认 `maxTotalTokens` 提升至 `60,000`（`maxSteps` 保持有界，探索更充裕），并在极薄内核中提供显式开关的「优雅收尾（Graceful Wrap-up）」能力：当步数达到上限前最后一步或 Token 逼近预算阈值时，注入收尾提醒并收起工具列表，引导模型基于已有证据完成最终回答，而非白屏熔断。

## 实现方式
- **工具源头塑形（`src/plugins/tool-grep/`）**：
  - 单行输出增加长度上限截断（默认 240 字符，避免长 Markdown 段落撑爆上下文）；
  - 当 `regex` 为 false 且 `pattern` 含 `|` / `.*` 等正则元字符且 0 命中时，返回简短可操作的纠偏提示。
- **上下文管理插件（`src/plugins/context-managed/`）**：
  - 实现 `ContextPolicy`（挂载于 `ctx.context`）并保留 `BasicContext` 零修改；
  - 维护三阶段管线：`L1 Micro-Compaction`（按字节/轮次折叠早于最近 K 步的大 `tool_result`，保留 `ToolCall`/`ToolResult` 一一配对与最近 `continuation`）→ `L2 语义摘要`（超过 `l2TriggerBytes` 时，把可安全切分的早期前缀通过可选 `summarizer` / 注入的 `ModelAdapter` 压缩为 `<context_summary>` 结构化工作记忆并按前缀摘要键缓存；失败或未提供摘要器时 Fail-Safe 降级为确定性滑窗丢弃早期成对轮次）→ `最终硬底线`（确保最终载荷 ≤ `maxBytes` 且每条内容均经 `redactText` 脱敏）；
  - 通过 `onSnapshot` / `getLastStats()` 暴露每次组装的原始字节、压缩后字节、节省字节、触发档位（`none` / `l1_micro` / `l2_summary` / `l2_fallback_trim`）与折叠条数，供轨迹观察与 Web 展示。
- **极薄内核优雅收尾（`src/kernel/loop.ts` & `loop-types.ts`）**：
  - `LoopOptions` 新增可选 `gracefulWrapUp?: boolean`（默认 `false`，确保既有 36 条内核契约测试 100% 行为不变；统一 Recipe 默认开启 `true`）；
  - 开启时：当处于最后一步（`step === maxSteps - 1`）或累计 Token 已达 `maxTotalTokens` 预警线（默认 85%）且仍有工具调用请求时，不再直接抛出 `max_steps` / 提前断电，而是留出一次无工具收尾请求（追加系统收尾提示、清空 `tools` 列表），让模型基于已有证据输出最终答案；若仍超硬预算或仍无答案则回退原有明确 `StopReason`。
- **统一运行时、CLI、Web 与 Eval 接入**：
  - `createUnifiedRuntime` 支持 `contextStrategy?: 'managed' | 'basic'`（默认 `'managed'`），并将 `read-only` 默认 `maxTotalTokens` 提升至 `60_000`；
  - CLI 支持 `--context basic|managed`、`eval` 支持 `--context basic|managed` 与 `--recipe` 协同对比；
  - Web 工作台状态与轨迹检视器展示当前上下文策略与最近一次上下文压缩统计（档位、压缩前/后体积、节省比例）；
  - 新增 `src/eval/tasks/context.ts`（3 道 Context 专项评测任务：多步高噪探索、多轮事实保真与紧预算长链路压缩，均配参考解自检），使种子评测集扩充至 15 题。

## 替代方案（已排除）
- **直接替换 `context-basic` 删除旧实现**：违背 `AGENTS.md` §8（保留可用默认基线与对照实验能力）；改为独立插件 `context-managed`，与 `context-basic` 并行存在并支持 A/B 对比。
- **强制要求单独配置摘要模型 `.env`**：增加本地上手门槛；改为默认复用当前主模型并带前缀缓存与失败降级。
- **在 `src/kernel/loop.ts` 无条件改变 `max_steps` 行为**：会破坏既有的步数硬上限契约测试；改为显式 `gracefulWrapUp?: boolean` 选项（默认 `false`），既保护内核基线契约又满足产品体验。

## 已知限制
- 首版 L2 摘要缓存在进程内存中（按工作区单实例运行生命周期存活），不落盘做跨重启长期记忆（`PLAN.md`/`MEMORY.md` 留待后续独立切片）。
- 优雅收尾的最后一次模型请求仍消耗少量输出 Token；当累计用量已彻底超过 `maxTotalTokens` 硬红线时，仍以物理熔断优先，不突破硬上限。

## 影响面
- 新增：`src/plugins/context-managed/`、`src/eval/tasks/context.ts`。
- 调整：`src/plugins/tool-grep/`、`src/kernel/loop-types.ts`、`src/kernel/loop.ts`、`src/recipes/read-only/config.ts`、`src/recipes/unified/`、`src/cli/`、`src/web/`、`src/eval/`。
- 保留：`src/plugins/context-basic/` 零修改；`CHK-001` 与既有全部 96 条测试完整保留。

## 回滚计划
将统一运行时默认 `contextStrategy` 切回 `'basic'` 并将 `gracefulWrapUp` 置为 `false` 即可一键回退默认行为；如需完全移除，删除 `src/plugins/context-managed/` 与 `src/eval/tasks/context.ts` 并还原相关增量即可。
