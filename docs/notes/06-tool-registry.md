# 06 · Tool Registry（动态工具注册与路由层）

- 状态：`[已实现]`（68 条单元与集成行为测试全绿；`read_file` 已迁移为独立可插拔工具插件）
- 关联代码：[src/plugins/tool-registry/index.ts](../../src/plugins/tool-registry/index.ts)、[src/plugins/tool-read-file/index.ts](../../src/plugins/tool-read-file/index.ts)、[src/recipes/read-only/index.ts](../../src/recipes/read-only/index.ts)
- 关联实验：无
- 关联演讲稿页：`slides/harness-engineering.html #slide-05`（待同步）

## 1. 要解决的问题

此前 [tools-readonly](../../src/recipes/read-only/index.ts) 将 `ctx.tools` 槽位与单个 `read_file` 工具硬编码在一起，无法动态挂载/卸载新工具，也没有统一路由、中间件拦截或工具元数据治理，难以平滑扩展至 `edit`、`write`、`bash`、权限审批、只读并发或 MCP 工具。

## 2. 理论参考 vs Harnevo 实际落地

参考成熟 Agent Harness（Claude Code、OpenAI Codex CLI、OpenCode）与 [00-harness-foundations.md §04](00-harness-foundations.md) 的工程模式，Harnevo 采用**“骨架向顶级看齐、首版保持克制”**的落地策略：

| 成熟 Harness 模式 | Harnevo 本轮实装 | 明确暂缓（零重构预留） |
| --- | --- | --- |
| 自描述工具契约 | `ToolSpec` 声明 `source`、`sideEffect`、`idempotent`、`validate`、`isConcurrencySafe`、`execute` | — |
| 动态热插拔与自动回收 | 基于 Cordis v4 `this.ctx.effect()` 绑定 `register()` / `useMiddleware()` 到调用方 Fiber | — |
| 统一路由与拦截管线 | 取消检查 → 路由（附可用工具列表自纠）→ 校验 → 洋葱中间件 → 执行 → 出口脱敏与 UTF-8 裁剪 | 人工审批 UI、错误自愈锦囊插件 |
| 按实际入参动态并发评估 | `isConcurrencySafe(call)` 先 `validate` 再判定，失败一律 Fail-Closed 返回 `false` | 内核多工具并行执行器（阶段 2） |
| 延迟加载防上下文膨胀 | `visibility: 'eager' \| 'deferred'` 与 `activate/deactivate` | `tool_search` 语义检索元工具 |
| 大输出防爆保护 | 出口统一脱敏 + 无乱码 UTF-8 裁剪，保留脱敏 `rawOutput` 进轨迹 | 临时文件 Offload 卸载策略 |

## 3. 核心机制与数据流

```text
ToolCall
  → signal.throwIfAborted()
  → 名称路由（未注册或未激活 deferred 返回 unknown_tool + 当前可用 eager/已激活工具）
  → spec.validate(rawArgs)（失败返回稳定错误码）
  → useMiddleware 洋葱链（支持前置拦截短路、计时审计与后置改写）
  → spec.execute(parsedArgs, execCtx)（非取消异常兜底为 status='error'，取消异常向上透传）
  → 出口统一 redactText + UTF-8 字节上限裁剪（保留受限 rawOutput 供脱敏轨迹）
  → ToolResult
```

- **内核零改动**：`ToolRegistry` 直接实现现有 `kernel` 的 `ToolRuntime` 契约，挂载到顶层白名单槽位 `ctx.tools`。
- **首工具插件化**：`read_file` 独立为 `src/plugins/tool-read-file/`（`inject: ['tools']`），在 `recipes/read-only` 中与 `ToolRegistry` 组合装配。

## 4. 踩坑与反模式

- **UTF-8 裁剪边界**：手写位运算回退 UTF-8 尾字节时，若 `maxBytes` 恰好对齐一个完整多字节中文字符末尾，朴素回退会误删最后一个完整字符；改用标准 `new TextDecoder('utf-8').decode(buf.subarray(0, maxBytes), { stream: true })` 可精确保留完整字符且绝不产生 `U+FFFD`。
- **取消信号不可被通用 `catch` 吞掉**：Registry 捕获工具业务异常转为 `status: 'error'` 时，必须先判断 `if (signal.aborted) throw error`，否则内核无法识别用户取消或工具超时并正确结算 `cancelled`/`unknown`。
- **Cordis Fiber 回收校验**：测试中使用 `fiber.dispose()` 销毁独立插件后可立即观测工具与中间件自动反注册，且 `unknown_tool` 提示绝不泄露未激活的 `deferred` 工具名。

## 5. 验证结果与未决问题

- `corepack pnpm@8.15.9 typecheck`、`test`（8 文件 68 条全绿，含 7 条新增 `tool-registry` / `tool-read-file` 契约与行为测试）、`build` 全部通过。
- 未决后续：阶段 2 可在不改 `ToolRegistry` 骨架的前提下，陆续独立挂载 `tool-edit`、`tool-write`、`tool-bash`、只读并行调度器与审批中间件。
