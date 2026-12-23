---
type: work-report
branch: main
issues: []
created_at: 2026-12-23
status: completed
---

# Slice 1B · 当前模型的最小只读闭环

## Issue

无独立 issue。承接 [1A 契约](2026-12-23-loop-contracts.md)、[ADR-004](../adr/ADR-004-minimal-loop-and-native-thinking.md) 和 [网关验证](../test-reports/2026-12-23-model-connectivity.md)。

## Understanding

用户明确要求继续实现、接入已验证模型与思考配置并跑通最小闭环；这是 Code Gate 授权。保持原生思考、单模型、简单结束与资源底线；不加显式规划、路由、恢复或周期探测。

## Investigation

- 读 README、架构/原则/路线图、相关 ADR、1A 工作记录、会话及模型验证报告，确认此前运行时只到未实现入口。
- 当前网关需要 reasoning_effort=high；none 的关闭语义不可靠，因此关闭按已验证方式省略字段。
- 原始 31 条红灯契约作为实现入口；保留既有 9 条探针/CLI 生命周期行为，将探针改为测试显式注入，避免真实凭证导致自动测试付费。

## Implementation

- 内核实现显式线性循环与内部 deadline/abort/UTF-8 限制，不依赖 Cordis/SDK/文件层。合法工具调用始终配对，异常结果保留未知或未执行。
- Cordis 装配 context-basic、model-openai-chat、tools-readonly、trace-jsonl；共享 redaction 处理已知凭证和日志中的原始推理状态。每个模块只暴露 index。
- 只读 Recipe 自动解析 .env，保留进程环境覆盖；从当前模型配置带入原生思考，不硬编码供应商凭证。不新增依赖。
- CLI 默认切换至只读问答，显示进度、日志路径与用量；单次/REPL 仍确保 finally 清理。拒绝并发 run，dispose 先取消并等待收尾再卸载插件树。
- 为当前协议添加可选 rawResponse/rawOutput 与耗时/预算字段，保持 JSONL v1 追加兼容。原始输出受读取上限与脱敏约束；不实现日志恢复。

## Acceptance Criteria

- [x] 明确实现授权与已确认/AI 细化边界。
- [x] 旧 31 条 Loop 契约由红转绿，并补充 5 条风险边界回归。
- [x] 真实模型完成 read_file → 观察回传 → 最终回答，且 high 和原生推理可观测。
- [x] 只读工具拒绝越界/凭证/逃逸符号链接；日志不保存已知密钥与完整推理。
- [x] 类型检查、54 条测试和构建通过。
- [x] 更新使用文档、状态、知识笔记与演讲稿待同步；未提交或推送。

## Tests

完整结果见 [验收报告](../test-reports/2026-12-23-minimal-loop.md)。实测 2 次模型、1 次工具、completed，合计 1828 Token；没有把思考 Token 重复计费。普通测试均使用显式 HTTP 替身和临时目录。

最终文档链接、模块边界、已知敏感值扫描、0600 轨迹权限与源码/构建入口帮助检查均通过。Loctek intent、8 条个人记录与差异检查通过；归档 dry-run 发现会夹带其他 main 活跃材料/待提交 intent，因此不执行整体归档。

## Files Changed

- `src/kernel/`：Loop、内部限制、领域/轨迹字段与公开导出。
- `src/plugins/context-basic/`、`model-openai-chat/`、`tools-readonly/`、`trace-jsonl/`、`redaction/`。
- `src/recipes/read-only/`、CLI 默认装配及显式注入的测试。
- README、AGENTS 现状、CONTRIBUTING、docs 架构/定位/路线图/笔记、slides 同步登记；ADR-004 状态、会话/工作/验收和个人关联记录。

## Behavior Preserved

保持 kernel 与具体 SDK/存储/UI 解耦、模块唯一出口、appFiber 幂等回收、EOF/REPL 清理、无自动重试、简单结束。保留旧探针可运行性，不改 Loctek 工具、长期规则的闸门或未知副作用处理原则。

## Follow-ups

- 用户已确认：简化 Loop、原生思考、接当前模型和一个最小闭环。
- AI 细化：Recipe 默认 8 次/120 秒/60 秒模型/5 秒工具/20000 Token/16 KiB；字节底线 128 KiB 上下文、256 KiB 编码请求、2 MiB 原始响应、64 KiB 原始读取、每批最多 32 调用；日志隐藏完整推理与私有连接标识，共 1 秒终止收尾。对应位置为配置、内核与各插件；不是用户逐字段确认。
- 限制：只支持已验证网关的非流式 Chat Completions；没有会话恢复、轨迹页面或长任务效果结论。文件边界是本地受信工作区机制，不是 OS 沙箱；脱敏不等于完备 DLP。
- 回滚：CLI 默认恢复为 baseline；撤回新增插件/Recipe 与 Loop 实现并还原相关状态文档即可回到 1A。保留本地轨迹供诊断，不自动删用户 .env；个人记录更正按 supersedes 追加。
