# Session Note: 路线 A — 文件工具加固、分段并发调度与端到端流式输出（微设计卡 #011）

## 决策背景
在完成三档权限与完整上下文管理后，对现有文件工具与主循环进行全面体检发现 4 类高价值短板：
1. `read_file` 固定只读前 64 KiB 字节，导致超过 64 KiB 的大源码或日志文件无法读取后半部分行，且缺单行超长截断；
2. `edit_file` 在 L4 缩进对齐时当 `sourceIndent === ''` 会误将 `newText` 内部嵌套缩进压平，且未吸收模型误抄 `read_file` 行号前缀的幻觉，亦不支持单次多处原子编辑；`write_file`/`edit_file` 均为非原子写且不支持大文件分块追加；
3. 主循环串行执行同一批次的全部工具调用，即便 `ToolRegistry.isConcurrencySafe()` 已实现；
4. 模型调用为非流式，长回复需干等 10–15 秒，且单步默认 `maxOutputTokens = 4096` 在开启原生思考时偶发 `model_truncated`。

## 用户决策
- 批准 **微设计卡 #011**（2026-12-27 用户确认全部 3 项推荐旋钮）：
  1. **推进方式**：按 A1（文件工具加固）→ A2（分段并发调度）→ A3（端到端流式输出）连续完成并重启验证。
  2. **文件工具增强**：`read_file` 流式按行跳过解除 64 KiB 死上限 + 单行截断；`edit_file` 修复嵌套缩进对齐、吸收行号前缀幻觉、支持 `edits` 数组多处原子编辑；`write_file` 支持可选 `append` 追加模式；写与编辑统一采用同目录临时文件 + `rename` 原子写入。
  3. **流式与输出上限**：流式默认开启（自动兼容非 SSE 普通 JSON 响应，保护全部测试替身与兼容网关），默认 `maxOutputTokens` 提升至 `8192`。

## 实现方式
### 切片 A1：文件工具加固
- `src/plugins/tool-read-file/read-file.ts`：使用分块流式扫描（检测二进制前 8 KiB 后逐块解码按换行符计数），跳过前 `offset - 1` 行并只收集目标窗口 `[offset, offset + limit - 1]`（窗口体积受 `maxWindowBytes` 保护，默认 64 KiB；单行超过 1,000 字符截断并保留省略提示），彻底突破 64 KiB 文件偏移上限。
- `src/plugins/tool-write-file/write-file.ts`：新增可选 `append?: boolean` 参数；整文件覆写与创建采用同目录随机临时文件写入 + `rename` 原子替换（异常时自动 `unlink` 清理残留临时文件）；`append: true` 使用 `appendFile` 安全追加并仍受总体积与路径守卫保护。
- `src/plugins/tool-edit-file/edit-file.ts`：
  - 修复 `alignReplacementIndent`：改为计算首行相对缩进差值并按相对缩进平移每一行，绝不压平 `newText` 内部嵌套层次；
  - 新增行号前缀剥离容错（例如 `12 | code` → `code`，仅在常规 4 级均未命中且 `oldText` 全部非空行均符合 `^\s*\d+\s*\|\s?` 时触发）；
  - 新增可选 `edits?: readonly { oldText: string; newText: string; replaceAll?: boolean }[]` 多处原子编辑（在内存中按序全部校验通过后再一次性同目录临时文件 + `rename` 原子落盘，任意一处失败整文件零修改）。

### 切片 A2：保序分段并发调度
- `src/kernel/loop-types.ts`：`ToolRuntime` 新增可选 `isConcurrencySafe?(call: ToolCall): boolean`。
- `src/plugins/tool-registry/registry.ts` & `src/plugins/permission/controller.ts`：`ToolRegistry` 支持可选并发安全守卫（`addConcurrencyGuard`），权限插件挂载守卫保证“当前权限模式下需要人工审批（`decision === 'ask'` 且未获本会话免审批）或被拒绝的调用”一律返回 `false`，避免并发弹出多张审批卡撞车。
- `src/kernel/loop.ts`：将单步 `calls` 按原始顺序切分为连续批次——连续 `isConcurrencySafe === true` 的只读调用合并为并发批（带最大并发度 `6` 限制），任何非并发安全调用（写/执行/需审批）独占单元素串行屏障批；所有工具结果严格按原 `toolCalls` 顺序落盘轨迹并追加进 `messages`，`AbortSignal` 取消时广播至整批并等待所有在途调用收敛后按 `unknown`/`not_executed` 结算。

### 切片 A3：端到端逐字流式输出
- `src/kernel/loop-types.ts` & `src/kernel/loop.ts`：
  - `PreparedModelCall.invoke` 增加可选第二参数 `onDelta?: (delta: ModelStreamDelta) => void`（`{ type: 'text'; text: string }`，绝不将隐藏思维链原文当作正文流式暴露）；
  - `LoopOptions` 增加可选 `onTextDelta?: (text: string) => void`，并在收到正文增量时转发给外层交互端（仅用于实时渲染，最终入账、上下文与轨迹落盘仍严格以完整 `ModelResponse` 为准）。
- `src/plugins/model-openai-chat/index.ts`：支持 `stream?: boolean`（默认 `true`，并附 `stream_options: { include_usage: true }`）；若响应 `Content-Type` 为 `text/event-stream` 则按行解析 OpenAI SSE 增量帧（聚合 `delta.content`、`delta.reasoning_content`、`delta.tool_calls` 分片与尾帧 `usage`），若响应为普通 JSON（如旧网关或测试替身）自动无缝走原有 JSON 解码路径。
- `src/recipes/read-only/config.ts` & `src/recipes/unified/index.ts`：默认 `maxOutputTokens` 提升至 `8192`；透传 `onTextDelta`；脱敏后下发给 Web / CLI。
- `src/web/` & `src/cli/`：Web 新增 SSE 事件 `text_delta` 并更新运行中气泡实时逐字渲染（断线或完成以 `run_finished` 完整正文为准）；CLI `run` / `chat` 实时流式输出正文增量。

## 替代方案（已排除）
- **跨写屏障将所有只读调用乱序提前并发**：会破坏模型有意编排的 `[write A, read A]` 因果依赖，导致读到旧内容或 `ENOENT`；坚持保序分段批处理。
- **对独立文件路径实施写-写并发**：存在符号链接/构建联动风险，且在 `ask` 模式下会造成多审批弹窗冲突；写与执行一律串行屏障。
- **强制所有模型调用只认 SSE**：会破坏现有全部返回普通 JSON 的单元测试替身和部分兼容代理；改为按 `Content-Type` 自动识别 SSE 与普通 JSON 双模兼容。

## 已知限制
- 部分第三方 OpenAI 兼容网关在 `stream: true` 时可能不支持 `stream_options` 或不返回尾帧 `usage`：若网关返回 HTTP 400 且启用了流式，适配器可在当前调用前降级说明或交由配置关闭 `stream: false`；同时实测本机 `.env` 网关流式兼容性后再确认默认开关状态。
- Web 流式渲染采用增量拼接 + 完成态全量 Markdown 校准（`run_finished`），不把半截未闭合代码块强行做复杂差异修补。

## 影响面
- 修改：`src/plugins/tool-read-file/`、`src/plugins/tool-write-file/`、`src/plugins/tool-edit-file/`、`src/plugins/tool-registry/`、`src/plugins/permission/`、`src/kernel/`、`src/plugins/model-openai-chat/`、`src/recipes/`、`src/web/`、`src/cli/`。
- 保留：`CHK-001` 评测中心全部契约与 17 道 Eval 种子任务完整保留。

## 回滚计划
各切片均高度解耦：`stream` 可通过配置关闭回退 `stream: false`；并发调度在 `ToolRuntime.isConcurrencySafe` 未提供时自动退化为纯串行；文件工具新增参数（`append`/`edits`）均为可选字段，完全向下兼容。
