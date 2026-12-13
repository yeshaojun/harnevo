---
type: session-note
branch: main
issues: []
created_at: 2026-12-13
---

# Session Note: 导入 Harness 笔记、制定防失控原则与构建工程化 HTML 演讲稿

## 决策背景

Harnevo 处于阶段 0（项目初始化，尚未实现运行时）。用户在正式启动代码开发前，提供了一份既有学习笔记（`harness工程-2026年07月12日-来自【得到大脑】.md`），希望将其纳入项目长期维护，随项目完善自动沉淀经验，并基于笔记生成高设计感、带工程化交互动画（如 Loop 动态流转）的 HTML PPT 演讲稿，同时确立防止后续开发与迭代失控的底层原则和约束。

## 用户决策

用户原话：“@[c:\Users\mi\Downloads\harness工程-2026年07月12日-来自【得到大脑】.md] 这是一个从0开始搭建harness的探索项目。我传的是一篇之前的笔记，我希望你帮我维护在项目中，我希望做如下两件事：1.随着我不断的完善项目，文档自动沉淀相关的经验和笔记；2.我希望根据文档内容，生成演讲稿，这个演讲稿我希望是HTML文件的PPT，我希望有非常高级的页面设计效果，然后通过工程化的动画来实现。我举个例子，比如我讲如何做loop时，有对应的动画效果；另外一件事，是在项目开始前，希望你帮我定一些规则和约束，和底层原则，让我后续的开发以及迭代不会失控”

| 条目 | 参与者 | 提出者（人/AI） | 决策人 | 确认状态 | 来源与证据 |
| --- | --- | --- | --- | --- | --- |
| 将既有笔记纳入项目维护、建立随开发沉淀机制、生成带工程动画的 HTML PPT、建立开发前防失控规则与底层原则 | 当前会话用户、当前助手 | 人提出核心目标与方向 | 当前会话用户（真实身份未知） | 已确认上述任务范围与目标 | 本节所引本轮用户原话（当前会话，无独立消息 ID，不读取私有会话库） |
| 采用 `docs/PRINCIPLES.md` + `docs/notes/`（含原文归档与 5 态状态机）+ `slides/harness-engineering.html`（单文件零 CDN 强依赖 14 页交互动画）的具体结构，以及对原笔记与规范张力的裁决方案 | 当前助手 | AI | 未单独取得用户对实现细节的逐项确认 | 助手执行判断（待用户验收反馈） | ADR-002 与本次文件变更 |

## 实现方式

1. **底层原则与防失控约束**：新增 [docs/PRINCIPLES.md](../../docs/PRINCIPLES.md)，定义 5 大底层原则、6 条防失控护栏，以及针对原笔记与项目规范 3 处张力（无限步数 vs 物理熔断、YOLO vs 权限底线、Go 示例 vs 未定技术栈）的显式裁决；在 [AGENTS.md](../../AGENTS.md) 第 9 条和 [README.md](../../README.md) 增补精简入口，原样保留全部 Loctek 规则段落。
2. **笔记接入与持续沉淀**：原样归档源笔记至 [docs/notes/archive/2026-07-12-harness-raw-note.md](../../docs/notes/archive/2026-07-12-harness-raw-note.md)；建立 [docs/notes/README.md](../../docs/notes/README.md) 沉淀指南与 5 态状态机；整理出 12 主题结构化基准笔记 [docs/notes/00-harness-foundations.md](../../docs/notes/00-harness-foundations.md)，标注原外部 OSS 签名图链接可能过期风险与 `[理论参考]` 状态。
3. **工程化 HTML PPT**：新增 [slides/README.md](../../slides/README.md) 与 [slides/harness-engineering.html](../../slides/harness-engineering.html)，包含 14 页完整内容与原生 SVG/Canvas/CSS/JS 工程化交互动画（含 Main Loop 单步/自动模拟器、DAG vs Harness 故障对照、Two-stage ReAct 切换、工具输出卸载、4 级 Edit 容错流水线、只读并行/含写串行泳道、Prompt 分层编译、Compaction 水位模拟、错误自愈与 System Reminders 对比、Middleware 人工审批交互台、Subagent 物理隔离沙箱、Trace 瀑布树与 Fail-to-Pass 靶机），内置键盘导航、演讲者提词器（`N`）和总览网格（`O`）。
4. **架构决策沉淀**：新增 [ADR-002](../adr/ADR-002-knowledge-and-slides-workflow.md)。

## 替代方案（已排除）

- **引入 Slidev / Reveal.js 前端构建工程**：提前引入额外构建依赖与配置维护成本，不符合阶段 0 轻量约束，故改为零外部依赖的单文件 HTML。
- **直接覆盖或修改原笔记作为唯一文档**：丢失原始出处且无法区分“社区理论”与“Harnevo 已验证实现”，故采用归档 + 结构化活文档分离模式。
- **在 `AGENTS.md` 中直接展开全部长篇原则与笔记规范**：会导致每次会话上下文膨胀，故拆入 `docs/PRINCIPLES.md` 和 `docs/notes/README.md` 并在 `AGENTS.md` 仅做指针引用。

## 已知限制

- 当前尚未选定 Harness 编程语言与运行时技术栈，因此笔记与 PPT 中所有技术原理均标注为 `[理论参考]`，暂未绑定真实代码路径或实测指标。
- 原导入笔记中的外部图床 OSS 链接带限时签名（`Expires=1789033211`，约 2026-09-10 到期），原归档文件中保留原链接作为历史记录，但图片可能已无法直接加载。
- 知识沉淀的“自动性”当前依靠 AI 协作规范（`AGENTS.md` §9）与迭代 DoD 关口执行，尚未建设自动化 CI 提醒或脚本。

## 影响面

- 新增：`docs/PRINCIPLES.md`、`docs/notes/README.md`、`docs/notes/00-harness-foundations.md`、`docs/notes/archive/2026-07-12-harness-raw-note.md`、`slides/README.md`、`slides/harness-engineering.html`、`.changes/adr/ADR-002-knowledge-and-slides-workflow.md`、本 session note 及个人关联记录。
- 修改：`AGENTS.md`（仅第 9 条与文档分工段落，Loctek 原文未改动）、`README.md`（文档入口列表）。

## 回滚计划

撤销上述新增文件并还原 `AGENTS.md`、`README.md` 对应段落即可完整回滚；个人关联记录如后续需更正归属，按 `supersedes` 新增记录，不覆写历史记录。

## 关联文件

- [底层原则与防失控约束](../../docs/PRINCIPLES.md)
- [知识沉淀指南](../../docs/notes/README.md)
- [Harness 基准笔记](../../docs/notes/00-harness-foundations.md)
- [工程化 HTML 演讲稿](../../slides/harness-engineering.html)
- [ADR-002](../adr/ADR-002-knowledge-and-slides-workflow.md)
