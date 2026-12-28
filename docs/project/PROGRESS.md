# 项目进度

> 本文件由 `node tools/loctek/sync-docs.mjs .` 自动汇总，目标定义见 [GOALS.md](./GOALS.md)。

<!-- loctek:manual:start -->
> 如需补充阶段备注或风险提示，可写在此区域内（自动同步不会覆盖）。
<!-- loctek:manual:end -->

<!-- loctek:progress:start -->
## 概览

- 活跃目标：2 / 总目标：2
- 进行中/待办 Issue：0 · 已归档完成 Issue：0
- 无 Issue 直提进展（性能优化/零散修复等）：11

## [G-01] 核心功能与需求交付（进行中）
> 按计划交付当前迭代的核心用户功能，并保持已有主流程回归稳定。

### 直提进展（无 Issue）
- `2026-12-27` 落地 project-registry 多项目注册表与 Web/CLI 热切换（外部项目隔离存储 ~/.harnevo/projects、切项目强制清授权回落 ask、跨项目 .env 分层回退），补齐 finishReason=length 截断自愈、.env 公开模板放行、remote_pipe_exec 精准化及缓存 0.1x 等效预算与百万上下文水位配置（26 文件 144 条测试全绿）（[intent](../../.changes/intents/main/2026-12-27T13-59-46-835Z-intent.md) · `main`）
- `2026-12-27` 落地模型分类重试与溢出自救、LoopHooks 与 Doom Loop 三阶梯守卫、大输出头尾保留与 Artifact 卸载、全链路 Token/缓存统计、Sticky L1 保 KV Cache、DSML 泄漏拦截及 Skills 渐进式披露与治理文档受控放行（25 文件 136 条测试全绿）（[intent](../../.changes/intents/main/2026-12-27T11-07-27-426Z-intent.md) · `main`）
- `2026-12-26` 补齐 Agent Harness 五大核心工程支柱：Eval 评测与 Web 对比中心（17 道基准题）、三档统一权限治理（ask/auto-edit/full-auto）、分级上下文管理（L1 微压缩 + L2 黏性摘要 + 优雅收尾）、文件工具加固/只读并发屏障/SSE 流式，以及零依赖原子会话持久化与 Fail-Closed 崩溃恢复（21 文件 110 条测试全绿）。（[intent](../../.changes/intents/main/2026-12-26T16-42-00-000Z-intent.md) · `main`）
- `2026-12-23` 落地 ToolRegistry（热插拔/中间件/延迟可见性/动态并发判定）、黄金 6 原语（read_file 分页、glob、grep、write_file、4 级容错 edit_file、bash+高危拦截）与 recipes/coding 双模式显式切换，78 条测试全绿。（[intent](../../.changes/intents/main/2026-12-23T15-08-00-000Z-intent.md) · `main`）
- `2026-12-23` 完成零框架本地 Web 工作台（Observatory Atelier 双主题、阶段 Loading、Round->Request->Record 轨迹可视化、同会话追问与 SSE 补发）及全局 harnevo 入口。（[intent](../../.changes/intents/main/2026-12-23T13-48-44-677Z-intent.md) · `main`）
- `2026-12-23` 跑通原生思考与 read_file 最小闭环，补齐 Loctek 工具；网页聊天仍为待确认设计。（[intent](../../.changes/intents/main/2026-12-23T10-37-18-261Z-intent.md) · `main`）

## [G-02] 性能优化与缺陷治理（进行中）
> 持续解决高频 Bug、性能瓶颈与稳定性隐患（允许不拆 Issue 直接修复并通过 `loctek-commit --goal G-02` 记录进展）。

### 直提进展（无 Issue）
- `2026-12-28` 修复轨迹 #7f9e9f12 暴露的两项连锁缺陷：内核新增 pausableDeadline 与 runWithoutToolTimeout 暂停审批期 toolTimeoutMs（仍严格响应 run.signal 取消/整轮超时），PermissionController 支持独立 approvalTimeoutMs 与明确 not_executed 提示；write_file(append=true) 新增非空边界自动补换行（兼容 LF/CRLF）与拼接处行号预览（26 文件 147 条测试全绿）（[intent](../../.changes/intents/main/2026-12-28T02-50-31-048Z-intent.md) · `main`）
- `2026-12-26` 补齐 Agent Harness 五大核心工程支柱：Eval 评测与 Web 对比中心（17 道基准题）、三档统一权限治理（ask/auto-edit/full-auto）、分级上下文管理（L1 微压缩 + L2 黏性摘要 + 优雅收尾）、文件工具加固/只读并发屏障/SSE 流式，以及零依赖原子会话持久化与 Fail-Closed 崩溃恢复（21 文件 110 条测试全绿）。（[intent](../../.changes/intents/main/2026-12-26T16-42-00-000Z-intent.md) · `main`）
- `2026-12-24` 根据真实白盒轨迹根治“目录下有哪些文件”消耗 23k Token 熔断的问题：新增 list_dir、默认剪枝 dist/build/coverage、空路径归一化及 build 前清旧 dist，79 条测试全绿。（[intent](../../.changes/intents/main/2026-12-24T02-52-00-000Z-intent.md) · `main`）

## 计划外修复与优化（未关联目标）

- `2026-12-23` 用户在审阅简化方案、1A 接口/测试和当前网关验证后，明确要求实现并跑通最小闭环。不能继续把 CLI 探针或独立 API 连通性当成 Agent 已完成工具闭环。（[intent](../../.changes/intents/main/2026-12-23-minimal-loop.md) · `main`）
- `2026-12-22` 1. 维护者提出两项核心工程诉求：构建可拆分、可重组、面向自进化探索的 Agent Harness（借鉴 DeepSeek Harness 的 Cordis 时空可组合机制与“模型可见 = 可通过轨迹观测”），同时在 AI 主导写代码的模式下，通过工程闸门牢牢把控机制细节与实验取舍。（[intent](../../.changes/intents/main/2026-12-22T15-31-00-000Z-intent.md) · `main`）
- `2026-12-12` 建立实验性 Agent Harness 项目文档与协作基础，并按用户要求发布到 GitHub。（[intent](../../.changes/intents/main/2026-12-12T13-16-25-826Z-intent.md) · `main`）
<!-- loctek:progress:end -->
