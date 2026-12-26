# 08 · Agent 评测体系理论参考（Anthropic Evals 精读）

- 状态：`[理论参考]`（外部工程实践精读；Harnevo 尚未落地自动化评测 Harness）
- 原文来源：[Demystifying evals for AI agents](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)（Anthropic Engineering，2026-01-09）
- 整理日期：2026-12-24
- 关联代码（当前底座）：[kernel](../../src/kernel/index.ts)、[trace-jsonl](../../src/plugins/trace-jsonl/index.ts)、[recipes/read-only](../../src/recipes/read-only/index.ts)、[recipes/coding](../../src/recipes/coding/index.ts)、[src/web](../../src/web/index.ts)
- 关联实验：无（后续用于指导 `experiments/` 对照评测与固定任务集基线建设）
- 关联演讲稿页：`slides/harness-engineering.html #slide-13`（待同步）

## 1. 要解决的问题

随着 Harnevo 完成最小只读闭环、[Tool Registry](06-tool-registry.md) 与 [黄金 6 原语编码模式](07-core-tools.md)，后续将进入上下文压缩、并行工具调度、循环纠偏、不同模型/思考配置对比等架构实验阶段。若缺少自动化、可复现的评测体系，团队会陷入“凭体感调优 → 线上或手动踩坑 → 修一个坏一片”的被动循环，也无法量化不同 Recipe 的真实收益与回归风险。

本文提炼 Anthropic Engineering 基于 Claude Code、Claude for Chrome 及一线生产客户的 Agent 评测方法论，作为 Harnevo 建设阶段 3 评测基线的理论参考。

## 2. 核心概念与词汇表

Anthropic 将 Agent 自动化评测拆解为 8 个基础构件，并特别强调 **Transcript 与 Outcome 的分离**、以及 **Model 与 Agent Harness 的联合评测**：

| 概念 | 定义与工程含义 |
| --- | --- |
| **Task（任务/用例）** | 单个测试用例，包含明确输入、初始环境与成功判定标准。 |
| **Trial（尝试）** | 对同一 Task 的单次运行。因大模型存在非确定性，需运行多次 Trial 以评估真实成功率与稳定性。 |
| **Grader（评分器）** | 对 Agent 表现某一方面打分的逻辑；一个 Task 可组合多个 Grader，每个 Grader 包含多项断言（assertions）。 |
| **Transcript（轨迹）** | 单次 Trial 的完整交互记录（提示词、思考/推理、工具调用、工具返回、中间结果与最终输出）。 |
| **Outcome（最终结果）** | Trial 结束时**环境中的真实最终状态**。Agent 嘴上说“机票已订好”只是 Transcript，数据库里是否真实生成订单才是 Outcome。 |
| **Agent Harness（智能体脚手架）** | 驱动模型作为 Agent 行动的系统（上下文组装、工具编排、循环控制）。**评测一个 Agent，本质上是同时评测模型与 Harness 的组合**。 |
| **Evaluation Harness（评测基础设施）** | 端到端运行评测的系统：准备隔离环境、注入任务与工具、并发执行、采集轨迹、运行 Grader 并聚合结果。 |
| **Evaluation Suite（评测套件）** | 围绕特定能力或行为组织的一组 Task 集合（例如客服退款/取消/升级套件）。 |

## 3. 评测方法论：Grader、套件分层与非确定性度量

### 3.1 三类 Grader 的组合

单任务可采用加权达标（weighted）、全通过（binary）或混合计分方式：

| 类型 | 常见手段 | 优势 | 局限 |
| --- | --- | --- | --- |
| **Code-based（代码评分）** | 单测（Fail-to-Pass / Pass-to-Pass）、字符串/正则匹配、静态分析（lint/type/security）、环境状态校验、工具调用与轨迹统计（轮次/Token） | 快、便宜、客观、可复现、易调试 | 对合法变体脆弱、缺乏细微语义判断力 |
| **Model-based（LLM-as-Judge）** | Rubric 评分、自然语言断言、成对比较、参考答案比对、多裁判共识 | 灵活、可扩展、能评估开放式产出与沟通质量 | 非确定性、成本更高、必须用人类标准持续校准 |
| **Human（人工评分）** | 领域专家评审（SME）、抽检、A/B 测试、标注者一致性（IAA） | 金标准，用于校准模型裁判 | 慢、贵、难以高频大规模运行 |

### 3.2 Capability Eval vs. Regression Eval

- **Capability（能力评测）**：“Agent 能做到多好？”起点通过率应偏低，聚焦当前薄弱项，提供清晰的“爬坡”目标。
- **Regression（回归评测）**：“以前能做的现在还稳不稳？”通过率应接近 100%，用于在优化能力或更换模型时兜底防退化。
- **演进机制**：当 Capability Eval 的任务被攻克并稳定达到高通过率后，应将其**“毕业”迁入 Regression 套件**持续运行。

### 3.3 四类主流 Agent 的评测实践

1. **Coding Agent**（如 SWE-bench Verified、Terminal-Bench）：以确定性单测为主检验结果正确性，辅以静态分析与代码质量 LLM Rubric，以及轨迹指标（轮次、工具调用数、Token、TTFT/总耗时）。
2. **Conversational Agent**（如 τ-Bench / τ2-Bench）：引入第二个 LLM 模拟多轮/对抗用户，综合检查**最终状态**（工单/退款记录）、**轨迹约束**（如 `<10` 轮）与**互动质量 Rubric**（共情、解释清晰、基于工具结果作答）。
3. **Research Agent**（如 BrowseComp）：结合 **Groundedness**（论断有检索依据）、**Coverage**（关键事实覆盖）与 **Source quality**（信源权威性），且因主观性强须高频与领域专家校准。
4. **Computer Use Agent**（如 WebArena、OSWorld、Claude for Chrome）：在真实或沙盒环境中检查 URL/页面/后端数据库/文件系统等最终产物，并评估工具选择策略（例如 DOM 提取快但耗 Token，截图慢但省 Token）。

### 3.4 度量非确定性的双指标：`pass@k` vs. `pass^k`

| 指标 | 定义 | 随 `k` 增大趋势 | 适用场景 |
| --- | --- | --- | --- |
| **`pass@k`** | `k` 次尝试中**至少成功 1 次**的概率 | 上升（趋近 100%） | 只要产出 1 个可用解即可的工具型场景（如生成候选方案、编码首轮通常重点看 `pass@1`） |
| **`pass^k`** | `k` 次尝试**全部成功**的概率（如单次 75%，则 `pass^3 ≈ 42%`） | 下降（趋近 0%） | 面向真实用户、要求次次稳定可靠的 Agent 场景 |

## 4. 从 0 到 1 建设路线图（Step 0–8）与核心反模式

| 阶段 | 步骤 | 关键实践与反直觉要点 |
| --- | --- | --- |
| **收集任务** | **Step 0 尽早开始** | 不必等几百道题；**20–50 个来自真实失败的小任务**就足够起步（早期改动效应大，小样本即可分辨信号）。 |
| | **Step 1 从手工与线上问题转化** | 把发版前的手工检查项、Bug 记录、真实故障直接转化为 Task，按影响度排序。 |
| | **Step 2 无歧义规范 + 参考解** | 两位专家应能独立给出一致的 Pass/Fail；Grader 检查的一切条件必须在题目中写明。若前沿模型出现 `0% pass@100`，**首先怀疑题目或 Grader 有 Bug**。为每题编写参考解验证可解性与评分器正确性。 |
| | **Step 3 构建平衡题集** | 必须同时覆盖“**应该触发**”与“**不应该触发**”两类样本（如联网搜索的过触发 vs 欠触发），防止单边评测诱导单边过拟合。 |
| **设计 Harness 与 Grader** | **Step 4 稳定隔离的运行环境** | 评测态尽量贴近生产态；每次 Trial 从干净环境启动，避免残留文件、缓存、资源争抢或**模型查看上一轮 `git history` 泄题**。 |
| | **Step 5 审慎设计 Grader** | ① **评产出而非死卡执行路径（grade what the agent produced, not the path it took）**，避免强校验工具调用序列误杀合理创意解法；② 多步骤任务引入**部分得分（partial credit）**；③ LLM-as-Judge 拆分为**分维度独立裁判**，并允许答 `"Unknown"` 降幻觉；④ 防作弊并严查 Grader 自身 Bug（文中案例：CORE-Bench 修复僵化数值精度判定、歧义描述与过严脚手架后，Opus 4.5 得分从 **42% 跃升至 95%**；METR 曾把“达到阈值”误写为“超过阈值”，反而惩罚了遵守指令的模型）。 |
| **长期维护** | **Step 6 坚持阅读 Transcript** | 读轨迹是 Agent 工程的核心能力——确认失败是“公平失败”（模型真错了）还是 Grader 误杀/Harness 束缚。 |
| | **Step 7 监控能力评测饱和** | 当评测趋近 100%（如 SWE-bench Verified 逼近饱和），只剩回归价值、不再提供能力区分度，需升级更长、更贴近真实复杂度的任务。 |
| | **Step 8 明确归属与 Eval-Driven Development** | 专职团队维护评测基建，产品/业务/领域专家通过 PR 贡献用例；践行**评测驱动开发**——先用低通过率 Capability Eval 定义预期能力，新模型发布时一跑即知哪些押注已成熟。 |

## 5. 全局可观测（瑞士奶酪模型）与外部工具生态

自动化 Eval 并非唯一手段，Anthropic 借用安全工程的**瑞士奶酪模型（Swiss Cheese Model）**说明多层互补关系：
- **自动化 Eval**：发版前与 CI/CD 的第一道防线，可复现、零用户影响，但可能偏离真实流量分布。
- **线上监控（Production monitoring）**：捕获真实分布漂移与未预料故障，但属于事后被动信号。
- **A/B 测试**：直接衡量真实留存与任务完成率，但周期长且难以解释“为什么变好/变差”。
- **用户反馈 + 人工抽读轨迹 + 系统性人工评估**：补足主观质量与盲区，并为 LLM-as-Judge 提供校准金标准。

附录提及的主流生态框架包括：**Harbor**（容器化大规模并发运行，Terminal-Bench 2.0 底层）、**Braintrust**（离线评测 + 线上可观测 + `autoevals`）、**LangSmith / Langfuse**（追踪、数据集与离线/在线评测）、**Arize Phoenix / AX**。作者的核心判断是：**框架只是载体，选顺手的即可，真正决定评测价值的永远是高质量的 Task 与 Grader**。

## 6. 理论参考 vs Harnevo 当前现状对照

| 评测要素 | Harnevo 当前已具备的基础 | 尚未具备 / 待建设缺口 |
| --- | --- | --- |
| **Agent Harness 入口** | `createReadonlyRuntime` / `createCodingRuntime` 均为可配置工厂，支持显式注入 `workspaceRoot`、`runsDirectory`、`model`、`thinking`、`budget` 并由 Cordis 干净 `dispose()` | 尚无面向批量评测的 Recipe 声明/矩阵配置机制 |
| **Transcript 采集与人工审阅** | `JsonlTrace` 已完整录制 `Round → Request → Record` 脱敏轨迹；`src/web` 本地工作台可直接白盒浏览历史 JSONL | 尚无评测报告页与“失败 Trial → 一键跳转轨迹回放”的串联 |
| **真实失败素材** | 已在实测中捕获典型故障（例如 [07 笔记 §4](07-core-tools.md) 记录的 `glob("**/*")` 扫出 `dist/` 导致 Token 爆炸） | 尚未将真实故障与双模式关键契约固化为标准 Task 集与 Fixture 仓库 |
| **环境隔离与 Outcome 检查** | 工具单测已有临时目录隔离经验与工作区边界校验 | 尚无通用 Trial 沙盒准备/清理、Outcome 断言与多类 Grader 组合层 |
| **非确定性统计与实验对比** | `LoopResult` 已暴露 `stopReason`、`durationMs`、`usage` | 尚无多次 Trial 调度、`pass@k` / `pass^k` 统计与 Recipe A/B 差异报表 |

## 7. 待后续 Design Gate 决策的问题

1. **目录与分层边界**：评测器是放在独立目录（如 `evals/` 或 `src/eval/`）并以零改动内核为红线，仅消费 Recipe 公开出口，还是作为独立插件槽位？
2. **CI 零成本回归 vs 真实模型基线**：如何切分 `FakeModel` 确定性回归（随 `pnpm test` 跑）与真实模型评测（手动触发、显式控制预算与费用）？
3. **首批 20–30 道任务构成**：优先覆盖 `read-only` + `coding` 的哪些高频场景与正/反例平衡（如工具效率、Bug 修复、安全拦截、诚实拒答）？
4. **Grader 演进节奏**：首版是否坚持 100% Code-based（Outcome + 约束性 Transcript 指标，不卡路径），将 LLM-as-Judge 留到开放式问答/研究类任务再引入？
