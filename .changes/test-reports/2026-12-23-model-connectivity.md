---
type: test-report
branch: main
issues: []
created_at: 2026-12-23
status: completed
---

# 独立 API 验证：连通性与原生思考

## 范围与授权

用户明确要求：“已填好，帮我验证一下模型连通性和思考模式是否正常。”

验证当前 `.env` 指定的自定义网关与模型。只发送固定算术题，不读取或发送仓库内容，不记录 API Key、URL、私有模型标识、鉴权头、完整响应或推理原文。使用 Node.js 内置 fetch/parseEnv，不新增依赖或生产适配器，不改变 Code Gate。

## 请求与复现条件

- 时间：2026-12-23；首个请求开始于 05:33:50 UTC。
- 协议：OpenAI Chat Completions 兼容，向配置的 API 根路径追加 `/chat/completions`，保持原有自定义前缀。
- POST 载荷：`model` 从本地环境读取、`stream=false`、`max_tokens=4096`、一条固定 user 消息；每次超时 60000 ms，不自动重试，不跟随重定向。
- 题目：“列出1到100之间所有满足以下条件的整数：能被7整除、除以5余3、不能被3整除。只输出升序数字列表，用英文逗号分隔，不要解释。”
- 预期最终答案：`28,98`。推理原文仅用于统计长度，不展示或落盘。
- 对照逐次改变思考参数；后五次还发送 `include_reasoning=true`。该字段本身没有在无 effort 对照中引出推理输出。
- 复测需保留同一份本地网关/模型配置；报告为避免泄露私有标识而省略地址及完整模型 ID，不支持脱离本地配置独立定位部署。
- 一次 GET `/models`：HTTP 200，配置的模型在列表中，但元数据未提供思考能力或参数声明。没有保存模型列表。

## 实测结果

所有 7 次生成请求均 HTTP 200、`finish_reason=stop`、最终答案正确。耗时为本次单样本观测，不据此判断能力或性能优劣。

| 请求参数 | 耗时 ms | reasoning_content 字符数 | 推理 Token | 输入 Token | 输出 Token | 合计 Token |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `thinking.type=enabled` | 1555 | 0 | 未提供 | 44 | 4 | 48 |
| `thinking.type=disabled` | 1945 | 0 | 未提供 | 44 | 4 | 48 |
| `chat_template_kwargs.thinking=true`，include_reasoning=true | 1494 | 0 | 未提供 | 44 | 4 | 48 |
| `enable_thinking=true`，include_reasoning=true | 768 | 0 | 未提供 | 44 | 4 | 48 |
| `reasoning_effort=high`，include_reasoning=true | 2422 | 602 | 270 | 70 | 274 | 344 |
| `reasoning_effort=none`，include_reasoning=true | 2594 | 536 | 221 | 70 | 225 | 295 |
| 省略 reasoning_effort，仅 include_reasoning=true | 746 | 0 | 未提供 | 44 | 4 | 48 |

供应商返回累计用量：输入 360、输出 519（其中已包含 491 个推理 Token），合计 879 Token。实际金额未核对定价，不估算费用；GET 模型元数据不计入生成请求数。

## 结论与配置处理

- **连通性通过**：当前地址、密钥和模型组合能正常生成答案，模型 ID 回显一致；没有把单纯鉴权通过当成生成成功。
- **原生思考开启通过**：`reasoning_effort=high` 返回独立的 `reasoning_content` 与 270 个推理 Token，以及正确最终答案。
- **开关兼容差异已确认**：本次 `reasoning_effort=none` 仍返回思考，不能把 none 当作已验证的关闭方法；省略该字段的对照没有返回推理内容，输出用量与答案本身一致。结论仅限本端点、模型与测试时点，不声称能观察服务端全部内部计算。
- `thinking.type`、`chat_template_kwargs.thinking`、`enable_thinking` 的请求虽被接受，但本次没有观察到推理输出；不能仅因 HTTP 200 声明这些字段生效，也不能由此断言底层模型不支持思考。
- 仅在本地 `.env` 追加 `HARNEVO_MODEL_REASONING_EFFORT=high`（如已存在则保留），不改动用户地址、密钥或模型配置。当前 `HARNEVO_MODEL_THINKING=enabled` 仍是意图配置，未来适配器应映射到实测有效载荷，不能把通用开关直接发送给该网关。

## 限制与未执行项

这是独立 HTTP 冒烟，**不是 Harnevo Loop、工具调用、流式输出或轨迹落盘的集成验收**。没有新增生产适配器、调用工具、请求完整思维链、运行任务集或修改默认 CLI；现有 Loop 未实现测试的红灯状态未因此改变。

每个载荷只有一个样本，未测稳定性、并发、长任务或服务端是否在不暴露元数据时仍执行内部推理。实现适配器时须保留模式差异，关闭模式不可无条件映射为 `reasoning_effort=none`。

交付检查：环境格式与差异空白检查通过；8 份相关文档的 41 个本地链接及用量合计核对通过，Loctek 个人记录 7 条与 intent 检查通过，acceptance 检查 0 条。另检查变更产物没有包含配置中的凭证、实际地址或私有模型标识。归档预览涉及尚待 Code Gate 的主线记录，未执行实际归档。未重跑与本次接口冒烟无关的 Loop 未实现测试。

## 参考与归因

[DeepSeek 原生文档](https://api-docs.deepseek.com/guides/thinking_mode/)与 [vLLM reasoning 文档](https://docs.vllm.ai/en/v0.29.0/features/reasoning_outputs/)用于选择有限参数对照，不代表自定义网关一定采用相同实现。本报告结论来自实际响应，网关过滤/改写参数的内部原因仍未知。
