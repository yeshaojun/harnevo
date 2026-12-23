# 04 · 最小只读 Loop：从契约到真实工具闭环

- 状态：`[已验证]`（54 条可控行为测试 + 一个真实模型仓库问答；不代表通用任务成功率）。
- 关联决策：[ADR-004](../../.changes/adr/ADR-004-minimal-loop-and-native-thinking.md)。
- 关联验收：[Slice 1B 报告](../../.changes/test-reports/2026-12-23-minimal-loop.md)。
- 关联演讲稿：Slide 03 / 04 / 05 / 13 已登记待同步，现有 HTML 动画仍为理论示例。

## 1. 当前已经实现什么

用户通过 1A 契约后，明确授权按简化方案实现并接入刚验证的模型。首个场景是“用 read_file 读取 README.md，再回答项目名称与目标”。

```mermaid
flowchart LR
  I[CLI 输入] --> C[上下文快照]
  C --> P[编码请求]
  P --> J[脱敏 JSONL]
  J --> M[真实模型]
  M -->|工具请求| T[校验并读取文件]
  T --> O[记录并追加观察]
  O --> C
  M -->|正常无工具最终文本| E[完成]
```

没有显式任务规划、plan/recover 路由、模型自动切换、自动重试、周期检测、流式或跨问题记忆。每次 REPL 输入也都是独立运行。

## 2. 代码边界与装配

| 模块入口 | 职责 |
| --- | --- |
| [kernel](../../src/kernel/index.ts) | 领域 IR、线性 Loop、预算/取消、合法工具配对与终止 |
| [context-basic](../../src/plugins/context-basic/index.ts) | 系统指令 + 当前消息快照，128 KiB 字节底线，不自动压缩 |
| [model-openai-chat](../../src/plugins/model-openai-chat/index.ts) | 当前网关的 payload/HTTP/响应转换、思考与续接；不控制 Loop |
| [tools-readonly](../../src/plugins/tools-readonly/index.ts) | 一个 read_file，参数/路径检查、64 KiB 原始读取上限、受限回传 |
| [trace-jsonl](../../src/plugins/trace-jsonl/index.ts) | 追加 JSONL、格式版本、私有文件权限、写入顺序与写失败传播 |
| [redaction](../../src/plugins/redaction/index.ts) | 已知秘密及常见凭证模式脱敏；日志隐藏原始推理与不透明状态 |
| [recipes/read-only](../../src/recipes/read-only/index.ts) | 读 .env、装配四个 Cordis Service、管理 run/dispose；不复制主循环 |

Cordis 只负责服务装配与子 Fiber 生命周期。内核明确依次调用端口，没有把控制流拆成互相触发的事件。`appFiber.dispose()` 行为延续 Slice 0；旧探针保留供测试显式注入，CLI 默认使用新 Recipe。

## 3. 原生思考与上下文

当前模型开启时发送 `reasoning_effort=high`，关闭时省略 effort，遵循 [独立接口验证](03-model-thinking-gateway-check.md) 中发现的当前网关差异。`none` 不能被当作当前网关已验证的关闭值。省略上层 thinking 配置时，不主动覆盖模型默认。

模型返回的 `reasoning_content` 作为供应商续接状态附在助手消息上，下一次工具结果请求按原协议带回；不作为最终回答、不改写为用户文本、不要求额外输出完整思维链。日志只存显式脱敏标记和接口用量，运行内的必要状态不被日志脱敏器改写。

先 `prepare()` 编码并冻结实际 body，再由内核等待请求快照追加成功，最后 `invoke()`。适配器保存的是同一个序列化 body，避免“记录一份，实际发送另一份”。不透明状态不默认跨模型迁移。

上下文超限明确失败，不静默裁掉历史；内核会再次检查工具调用与结果配对，插件即使意外丢弃工具结果，也不能发出非法下一次请求。128 KiB 是可观察的字节底线，不是精确 Token 窗口估计。

## 4. 运行底线与错误路径

- 正常 stop + 无工具 + 非空最终文本才完成；截断、拒答、未知/矛盾结束码和空回答报 error。
- 每次模型调用尝试计一步，最后一步的合法回答可以完成；若还需下一步却没额度，停止派发新工具并记录 not_executed。
- Recipe 默认 8 步、120 秒总时限、60 秒模型、5 秒工具、20000 累计 Token、16 KiB 工具回传；配置覆盖见 [贡献指南](../../CONTRIBUTING.md#本地模型配置)。内核没有供应商相关默认值。
- 总时限约束上下文、记录、模型、工具；取消和 deadline 沿 AbortSignal 传递。端口不响应时有界停止等待，不能声称底层动作必然已停止；未知工具结局保留 unknown。终止记录额外共享最多 1 秒收尾窗口，不再派发模型或工具。
- 输入/输出用量使用供应商 usage，输出已包含其计入输出的推理 Token；缺失用量时若还需继续则保守停止。预算是调用后观测约束，不承诺精确费用硬封顶。
- 参数/读取错误可作为工具错误结果回传，由同一模型回答；无自动重试。对重复调用不判断“是否聪明”，只保证资源有界。
- 工具串行派发、每批最多 32 个调用；重复/不完整调用 ID 在执行前拒绝，不为无效协议编造成功结果。
- 轨迹写失败停止新操作；实际动作后写失败不自动重放。一个 trace 实例写入失败后保持失败，需重建运行时处理，不假装日志健康。

工具拒绝工作区外、绝对/隐藏/凭证路径、运行产物和逃逸符号链接；只打开普通文件。文本在回传前做已知凭证/常见赋值模式脱敏。它不是完备 DLP 或对抗恶意目录并发替换的操作系统沙箱；工作区默认是维护者控制的本地目录。

## 5. JSONL v1 与恢复边界

每个 Round 一个 `runs/<timestamp>-<roundId>.jsonl`；文件独占创建、0600 权限，目录默认 0700。追加事件：

| type | 主要内容 |
| --- | --- |
| round_started | 输入、模型标识、实际预算与 thinking；共同包含 formatVersion / roundId / seq / at |
| model_request | 稳定 requestId 与脱敏后的真实 payload 快照 |
| model_response | 相同 requestId、归一化响应/用量/原始响应与请求耗时 |
| tool_result | 关联 requestId / callId、真实状态、模型可见输出、必要时受限原始输出、耗时 |
| round_finished | StopReason、细分 detail 与运行耗时 |

JSONL 中推理/续接和已知敏感字段有明确脱敏标记，不承诺逐字重放。`rawOutput` 最多保留本次受限读取的原始观察，不代表保存完整大文件。

当前只查看，不自动续跑：无结束事件或尾部不完整行意味着中断/结果待核实，不覆盖旧日志、不自动重做任何动作。未知格式版本不能当作可恢复状态。Fork、Diff、可视化及 StateStore 都是后续任务。

## 6. 验证与经验

54 条自动测试覆盖现有 CLI/探针、36 条 Loop 行为，以及真实文件/HTTP 替身/Cordis/JSONL 集成。所有网络替身都显式注入，普通测试不会因本机 .env 已填写而误调用付费模型。

真实验收：2 次模型请求、1 次成功 read_file、completed；两次请求均 high，响应报告推理 Token 分别 1 和 9。合计输入 1683、输出 145（含推理 10）、总量 1828 Token；金额未估算。只验证了一个小场景，没有长任务或跨模型结论。

一个回归测试发现 UTF-8 前缀截断后复用流式解码器会把未完成字符补成替换字符，导致 24 字节限制实际输出 25 字节。修复为前缀独立解码、截断标记独立追加，并保留多字节边界回归。测试绿灯后没有因此扩大到通用字符串处理框架。
