## Why

CLI 需要从生命周期探针变成能读取仓库并回答问题的最小 Agent。用户已确认原生思考与简单结束，并授权接入当前模型；本检查点同时保存相关文档、网页交互提案与 Loctek 补装记录。

## What Changed

- 实现有界线性 Loop，接入上下文、当前 Chat Completions 网关、原生思考续接、只读 read_file 和脱敏 JSONL；CLI 默认运行只读 Recipe。
- 补齐可控行为与集成测试，保留旧探针测试基线；同步配置、限制、事实状态与验证笔记。
- 补装三项 Loctek 工具及人类汇总文档。网页聊天仅有待确认设计，未改变默认入口或会话行为。

## Files Changed

- `src/kernel/`：领域协议、执行循环、取消/预算/工具配对与契约测试。
- `src/plugins/`、`src/recipes/read-only/`、`src/cli/`：协议适配、只读权限、脱敏/轨迹、生命周期与集成测试。
- `docs/`、README / CONTRIBUTING、`slides/README.md`：使用说明、实现边界、知识与待同步登记。
- `tools/loctek/`、规则入口与 `.changes/`：补装工具、意图、证据和逐项归属；逐文件职责见下方 intent。

## Behavior To Preserve

- 内核不依赖 SDK、UI 或存储；简单结束，无自动重试/规划/恢复。
- 原生思考续接、工具 ID 配对、参数和文件权限检查、有界预算及取消，未知结果保持 unknown。
- 实际请求先脱敏记录再发送；密钥、私有连接与原始思考不落盘。`.env`、`runs/` 和构建产物不提交。
- 旧探针清理行为、项目既有 Loctek 修正、用户确认与 AI 提案的区分。

## Validation

- 本次 typecheck / build 通过；5 文件 54 条测试全通过，未调用真实模型。
- L0 无知识项命中；L1 已检查边界、回归、安全和资源，无源码阻断项。
- Loctek 权限、intent、10 条个人记录、知识格式和文档同步检查通过；零条 acceptance/结构化知识检查不代替功能验收。
- 历史真实闭环：[验收报告](../test-reports/2026-12-23-minimal-loop.md)，2 次模型、1 次工具、1828 Token。当前已知敏感值扫描无命中。

## Risks

CLI 会使用已配置服务并发送受限工作区文件，可能产生费用；只验证当前网关与单场景。文件边界不是 OS 沙箱，取消不证明远端已停止计费。网页/全局 Harnevo 命令/跨轮会话未实现；设计仍待确认。全局 skill 来源锁仍有 root 权限尾项。旧项目脚本/配置保留，GOALS 仍为模板，旧 ADR 尚未进入新汇总。改动较大，合并或发版前建议补做 loctek-test-review（L2）。

## Rollback Plan

按 intent 的文件职责分离撤回，或使用 git revert；恢复旧默认入口时同步文档。保留用户 .env / runs 与此前历史。全局 skill 使用独立备份回滚，不由本仓库提交处理。

## Loctek Records

- Intent: `.changes/intents/main/2026-12-23T10-37-18-261Z-intent.md`
- Decisions: `.changes/adr/ADR-004-minimal-loop-and-native-thinking.md`
- Work: `.changes/work-reports/2026-12-23-minimal-loop.md`
- Provenance: `.changes/session-notes/2026-12-23-checkpoint-commit.md` 及其中引用的会话记录。用户真实身份未知；Git 作者不代表决策归属。
