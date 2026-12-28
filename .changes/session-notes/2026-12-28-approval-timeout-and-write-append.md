# Session Note: 轨迹 #7f9e9f12 修复 — 审批超时解耦与 write_file 追加防粘连

## 决策背景
分析真实运行轨迹 `#7f9e9f12`（48 步耗尽、`stopReason=completed` 但测试文件未完成）时定位到两条连锁工程缺陷：
1. `loop.ts` 的 `toolTimeoutMs`（90s）包裹了整个 `ports.tools.execute()`，将 `PermissionController` 中等待人类点击审批的时间算进工具执行超时；审批等待超 90s 后返回裸 `tool_timeout`（`status=unknown`），误导模型认为「大文件写入超时」，进而把 5 个常规测试文件强行拆成 25 步小块 `write_file(append=true)`。
2. 全部 30 次 `write_file`（含 20 次 `append=true`）的模型参数均无首尾换行，而 `write_file` 纯字节拼接且不回显边界预览，导致 5 个测试文件在每个分块边界粘连、报 67 个语法错误，模型被迫耗尽剩余步数推倒重来。

## 用户决策
用户确认执行两项修复：
1. **P0**：解耦人工审批等待与工具执行超时（审批期间暂停 `toolTimeoutMs` 计时，审批超时/拒绝时向模型明确汇报工具尚未执行、与文件大小或性能无关）。
2. **P1**：加固 `write_file(append=true)`——原文件非空且首尾边界均无换行时自动补换行防粘连，回显拼接处前后 2 行带行号预览，并在工具描述中明确常规文件应整文件一次写入。

## 实现方式
1. **内核与工具运行时（P0）**：
   - `src/kernel/limits.ts`：新增 `pausableDeadline(parent, ms, detail)`，支持 `pause()` / `resume()`，暂停期间停止单工具倒计时但仍严格转发 `parent`（`run.signal`）取消信号。
   - `src/kernel/loop-types.ts` & `src/kernel/loop.ts`：`ToolRuntime.execute` 增加向后兼容的可选第 4 参数 `options?: ToolExecuteOptions`（含 `runWithoutToolTimeout`），内核通过 `pausableDeadline` 实现暂停/恢复，绝不向内核泄漏权限/UI 概念。
   - `src/plugins/tool-registry/types.ts` & `registry.ts`：将 `options?.runWithoutToolTimeout` 透传至 `ToolExecutionContext`。
   - `src/plugins/permission/types.ts` & `controller.ts`：审批等待通过 `ctx.exec.runWithoutToolTimeout` 执行；新增可选 `approvalTimeoutMs`（默认不设短超时，跟随 `run.signal`），配置时若审批超时返回 `status: 'not_executed'` 与明确的 `permission_denied[approval_timeout]` 说明；若在无 `runWithoutToolTimeout` 环境下遇 `tool_timeout` 也清晰识别为审批超时、工具未执行。
2. **`write_file` 工具（P1）**：
   - `src/plugins/tool-write-file/write-file.ts`：`append=true` 且已有文件非空时，使用 `O_NOFOLLOW` 安全读取原文件，若原文件末尾非 `\n` 且新增内容非空且开头非 `\r`/`\n`，自动补齐换行（遵循原文件 LF/CRLF 风格并计入 `maxWriteBytes` 上限），返回文本中附带拼接处前后各 2 行带行号预览与 `autoNewline` 标记；更新工具描述提醒单次支持 512 KiB 常规文件直接整文件写入。

## 替代方案（已排除）
- **将权限审批直接内置进 `src/kernel/loop.ts`**：违背极薄内核与模块解耦原则，引入权限/UI 语义污染内核。
- **仅加大 `toolTimeoutMs`（例如改到 10 分钟）**：会导致真正卡死的 `bash` 命令要等 10 分钟才超时，且依然无法区分“审批超时”与“执行超时”。
- **`write_file(append=true)` 仅回显预览不自动补换行**：已实测模型/兼容网关在连续 30 次调用中持续产出无首尾换行的 `content`（甚至模型自己声明要加前导换行后仍缺失），仅靠预览仍会迫使模型额外消耗 `edit_file` 修复步数。

## 已知限制
- 若用户需要按纯字节精确拼接（不跨行追加）同一个无换行文本片段，应使用 `edit_file` 或一次性整文件写入；`write_file(append=true)` 定位于大文本/代码文件按行分块追加。
- 人工审批等待期间仍受整轮 `maxDurationMs`（当前默认 600s / 900s）与用户主动取消（`run.signal`）约束，避免永久悬挂。

## 影响面
- `src/kernel/limits.ts`, `src/kernel/loop-types.ts`, `src/kernel/loop.ts`, `src/kernel/index.ts`
- `src/plugins/tool-registry/types.ts`, `src/plugins/tool-registry/registry.ts`
- `src/plugins/permission/types.ts`, `src/plugins/permission/controller.ts`
- `src/plugins/tool-write-file/write-file.ts`
- 对应单元测试：`src/kernel/loop.test.ts`, `src/plugins/permission/permission.test.ts`, `src/plugins/tool-write-file/tool-write-file.test.ts`

## 回滚计划
- 回滚本提交即可恢复原有单计时器 `deadline` 与纯字节 `appendFile` 行为；所有新增接口字段均为可选参数，无持久化或协议破坏性变更。
