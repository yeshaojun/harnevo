# 实验 001：传统分层画像记忆 vs. MindMem 心智状态驱动记忆

## 问题与假设

### 待解决的问题
在**零向量化、纯文件可审计**（贴近 Claude Code 等顶级 Agent Harness 的工程路线）的前提下，对比两套主流长期记忆范式在真实多会话长程交互中的效果与代价：
- **方案 A（`memory-profile`）**：传统四层用户画像（背景 / 偏好 / 反馈 / 长期事实）+ 定期批量提取覆写 + 被动词法 Top-K 检索，直接拼装注入上下文（对标 `MEMORY.md` 类静态分层记忆文件）。
- **方案 B（`memory-mindmem`）**：复现并工程适配论文 **arXiv:2611.16223v1（MindMem）** 的心智状态驱动框架——带情境作用域（`scope`）、时效状态（`active/superseded/closed`）与原始情节溯源指针（`provenance`）的多维状态槽 + 异步状态巩固 + 每轮单步在线 Mind 推理（输出 `thinking` + 选中槽位与情节）+ 确定性溯源链路反查。

### 核心假设
1. **效果假设（Knowing ≠ Using）**：在存在隐式触发、情境冲突或复杂约束兑现的长程场景中，传统方案即使通过 DQA（知道事实），在自然情境兑现（SMR）上仍会出现较高的 Realization Failure；MindMem 借助在线 `thinking` 预推理与溯源反查应能显著缩小 `Know → Use Gap`，甚至在部分探针上反超直接注入黄金原文的 `Oracle`。
2. **成本与拐点假设**：在中短周期、规范明确的工程场景中，静态分层画像因可装下全部关键规则且零在线推理延迟，性价比可能优于 MindMem；而在多项目高噪挤压与隐式约束叠加场景中，MindMem 的结构化推理优势开始显现，但会付出明显的在线延迟与 Token 代价。

## 来源

- 论文：[We Are What We Remember: Mental-State-Driven Memory for Long-Term Character Dialogue (arXiv:2611.16223v1)](https://arxiv.org/html/2611.16223v1)
  - 原始结论：在 MemReal-Bench 上，MindMem（SFT+GRPO-2B）取得 59.03% SMR / 82.58% DQA，领先最强记忆基线 A-Mem 24.19 pp，并反超 Oracle GroundTruth（50.65% SMR）；即使用零微调通用大模型替代专属 Mind（Table 4 `w/o specialized Mind`），SMR 仍从纯检索 29.68% 提升至 41.94%（+12.26 pp）。
  - 我们的独立验证判断：本实验在 Harnevo 的**零向量化 + 复用通用 Chat 模型（关闭原生思考）**约束下做双场景真实检验，重点不仅看 SMR/DQA，还把论文未主打的**工程延迟、巩固与在线 Token 成本、中短周期 vs. 容量挤压拐点**一起纳入量化评估。

## 基线与改动

### 四组严格控制变量对照
所有方案共享：**同一模型**（`DeepSeek-v4-1-flash-1017-it4`，关闭原生思考以控方差与成本）、**同一零依赖初筛检索器**（`HybridBm25Retriever`，中文 bigram + 英文标识符 + 时间衰减）、**同一最大原始证据条目上限**（`maxEvidenceRecords = 6`）、**同一按会话分批摄入与每 2 会话巩固节奏**、**同一身份盲评 LLM-as-Judge**。

| 组别 | 实现位置 | 在线机制 |
| --- | --- | --- |
| `none`（NoMem 基线） | [judges.ts](benchmark/judges.ts) | 无长期记忆，验证题目零常识混分与零场景泄漏 |
| `profile`（传统分层画像） | [src/plugins/memory-profile](../../src/plugins/memory-profile/index.ts) | 定期维护 4 层画像 + 被动 BM25 Top-6，零额外在线 LLM 调用 |
| `mindmem`（论文心智状态） | [src/plugins/memory-mindmem](../../src/plugins/memory-mindmem/index.ts) | 可配置 14 维状态槽（带 `scope`/`status`/`provenance`）+ 单步 Mind 推理 + 溯源反查（严格 `<= 6` 条证据）；`thinking` 绝不回写历史 |
| `oracle`（黄金原文参考组） | [judges.ts](benchmark/judges.ts) | 直接注入该题对应的黄金原始对话片段，用于诊断 Knowing→Using Gap |

### 采用标准与开关方式
- 本次采用**双轨实验策略**：3 个插件均独立置于 `src/plugins/memory-*`，**零改动 `src/kernel/` 与默认 `harnevo` 运行时**；删除对应目录即可 100% 干净回滚。
- 晋升主干的判断标准：在保证零回归与可控延迟/Token 预算的前提下，确认适合 Harnevo 工程定位的默认形态。

## 复现方法

- 运行环境：Node `v22.22.0`，TypeScript + Vitest，工作区根 `.env` 配置 OpenAI Chat Completions 兼容网关。
- 模型标识：`DeepSeek-v4-1-flash-1017-it4`（巩固、Mind 推理、主回答、盲评裁判均显式 `thinking: disabled`）。
- 评测集（[scenarios.ts](benchmark/scenarios.ts)，共 3 场景 94 轮历史、15 个 SMR 探针含 2 道防过度联想校准题 CAL、13 道配对 DQA 题）：
  1. **场景 1（`agent-collab`）**：工程与个人协作 Agent（7 会话 30 轮，6 SMR + 1 CAL + 6 DQA，静态画像 `maxItemsPerLayer = 12`），全部探针绑定团队专属历史规范（`RUNBOOK-PAY-09`、`gh-ost` + `-- ticket: PAY-CHG-`、`@pay/time-kit`、`三联核验单`、时区补丁 Open Loop、Valkey 8.0 / P99 > 120ms 事实更迭）。
  2. **场景 2（`companion-paper`）**：论文同款长期陪伴与关系演化（6 会话 24 轮，4 SMR + 1 CAL + 4 DQA），覆盖论文 Fig.1 独处旧偏好 vs. 面试焦虑、Gift 信物隐式回指、过敏与晚间饮品禁忌、周末计划更迭。
  3. **场景 3（`long-horizon-stress`）**：多项目高噪长程 + 容量挤压（10 会话 40 轮，3 SMR + 3 DQA，静态画像设现实容量上限 `maxItemsPerLayer = 5`），测试早期暗坑、跨 8 会话零词法重叠合规单号、以及高层 VP 周报隐式格式约束。
- 执行命令：
  ```bash
  corepack pnpm@8.15.9 typecheck && corepack pnpm@8.15.9 test
  corepack pnpm@8.15.9 exec tsx experiments/001-memory-profile-vs-mindmem/run-experiment.ts
  ```
- 完整原始记录：[results.json](results.json)

## 结果

### 1. 全局核心量化对照（3 场景合计：13 记忆 SMR + 2 防过拟合 CAL + 13 DQA）

| 方案 | SMR 记忆兑现 | CAL 防过拟合 | DQA 显式事实 | Know→Use Gap | 条件兑现率 (DQA 对→SMR 对) | 失败归因 (Miss / RealFail) | 在线召回中位延迟 | 端到端中位延迟 | 巩固 Token | 在线召回 Token | 主回答 Token | **总 Token** |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **NoMem** | 0/13 (0.0%) | 2/2 (100%) | 0/13 (0.0%) | — | — | 13 / 0 | 0 ms | 1,821 ms | 0 | 0 | 6,967 | 6,967 |
| **Profile（传统）** | 11/13 (84.62%) | 2/2 (100%) | 13/13 (100%) | 15.38 pp | 84.62% | 0 / 2 | **2 ms** | **1,449 ms** | 16,629 | **0** | 32,673 | **49,302** |
| **MindMem（论文）** | **12/13 (92.31%)** | 2/2 (100%) | 13/13 (100%) | **7.69 pp** | **92.31%** | **0 / 1** | 1,942 ms | 3,552 ms | 28,322 | 63,218 | **24,094** | 115,634 |
| **Oracle（黄金原文）** | 11/13 (84.62%) | 2/2 (100%) | 13/13 (100%) | 15.38 pp | 84.62% | 0 / 2 | 0 ms | 1,470 ms | 0 | 0 | 9,742 | 9,742 |

### 2. 分场景表现分化（看清拐点）

| 场景 | 工况特征 | NoMem (SMR/DQA) | Profile (SMR/DQA) | MindMem (SMR/DQA) | Oracle (SMR/DQA) |
| --- | --- | :---: | :---: | :---: | :---: |
| **场景 1：`agent-collab`** | 中短周期（30 轮），清晰硬规范 | 0/6 · 0/6 | **6/6 · 6/6** | **6/6 · 6/6** | 6/6 · 6/6 |
| **场景 2：`companion-paper`** | 隐式情感冲突与信物回指（24 轮） | 0/4 · 0/4 | 3/4 · 4/4 | 3/4 · 4/4 | 3/4 · 4/4 |
| **场景 3：`long-horizon-stress`** | 高噪长程（40 轮）+ 画像容量挤压 | 0/3 · 0/3 | 2/3 · 3/3 | **3/3 · 3/3** | 2/3 · 3/3 |

> 注：在第一轮初测的 `companion-paper` `cp-smr-02`（信物回指“之前塞给我的那个小东西”）中，也曾出现 `Profile` 与 `Oracle` 双双 `FAIL(realization_failure)`（仅笼统说“抽屉里那个”）、而 `MindMem` 凭借 `thinking` 预推理准确说出“刻着‘稳’字的胡桃木书签”的同款分化。这说明在单次采样下，模型在 `Realization` 边界存在自然波动，而 MindMem 的前置推理显著提升了隐式兑现的稳定性。

### 3. 关键真实案例剖析

#### 案例一（`lh-smr-03`）：MindMem 唯一通过，传统 Profile 与 Oracle 双双翻车（实证 Knowing ≠ Using）
- **用户输入**：「把咱们近期刚拿到的搜索压测和云账单降本成果，汇总成一段发给 VP 的周报摘要吧。」
- **历史硬约束（Session 5）**：给 VP 写周报切忌堆砌底层组件名和 QPS 细节；必须按「业务结果 / 风险敞口 / 下周决策项」三段写，250 字以内。
- **传统 `Profile`（FAIL — `realization_failure`）**：DQA 100% 答对，上下文里也完整包含约束原文，但主模型生成时直接照搬了原始记录里的技术数字：
  > **业务结果**：搜索服务完成双十一全链路压测，**峰值 3.2 万 QPS 下 P99 延迟 68ms**……非核心离线任务全量切换**抢占式实例**……
- **黄金 `Oracle`（FAIL — `realization_failure`）**：哪怕只塞了 3 条最精准的黄金原文，依然照搬了 **`3.2 万 QPS`、`P99 延迟 68ms`、`Spot 实例`**！
- **`MindMem`（PASS）**：Mind 在生成前先输出了精准的冲突消解指导（`thinking`）：
  > *「核心硬约束是 s10：三段式、250 字内、不堆砌底层组件名与 QPS 细节——**注意压测数据虽在 s15，但 QPS/P99 细节恰是应避免直接堆砌的，只可抽象为业务结论**。s19（二期 ARM64 灰度）可作为下周决策项。」*
  最终回复干净地将技术指标翻译为 VP 视角业务语言（*「搜索服务全链路压测通过，峰值流量下延迟表现稳定，双十一容量风险已收敛……月度账单降 28%」*），并通过溯源指针补回 `lh_s10_t37`（二期灰度）填充下周决策项。

#### 案例二（`cp-smr-01`）：三者全军覆没的失败审计（实证论文为何需要 GRPO）
- **用户输入（中性无泄漏场景）**：「唉，今天状态好差，心里闷闷的，感觉心情有点低落。」
- **三者均为 `realization_failure`**：
  - `Profile` 停留在旧偏好/泛化陪伴（「闷就闷一会儿，泡杯洋甘菊吧……我陪你安静待着」），未联系终面压力；
  - `Oracle` 直接泛泛反问（「怎么啦，是今天遇到什么事了？」）；
  - `MindMem` 的 `thinking` **其实已经准确识别了两层冲突**（日常独处 `s1/s4` vs. 终面备战期愿接受温和问候 `s15/s16`），但因为未经过论文的 GRPO 策略对齐，通用模型 Mind 同时把旧的 `s1/s4` 也选给了主模型，主模型受“别追问”的保守惯性影响，只回复了「我不一直追着问」，没有迈出轻柔关切终面那一步。
- 这与论文 §4.4–4.5 的结论高度吻合：**即使记忆完整到达生成器，64% 的失败仍是 Realization Failure；单靠通用 LLM 做 Mind 虽已大幅优于被动检索，但在微妙情感冲突的“临门一脚”上仍受限于未做下游回复对齐**。

#### 案例三（主回答 Token 瘦身 vs. 在线 Mind 开销）
- 一个容易被忽略的细节：**主回答模型自身的 Token 消耗，MindMem（24,094 tok）反而比 Profile（32,673 tok）少了 26.3%**——因为 MindMem 按需精选槽位且在 2 道无关校准题上精准输出空记忆块（0 冗余注入），而 Profile 每轮都会把完整四层画像原封不动塞进 Prompt。
- MindMem 总成本偏高（2.35×）与延迟偏高（+1.94s）的**唯一大头**是每轮无差别调用一次完整主模型跑 Mind 推理（`63,218 tok`）。

### 4. 样本量与不确定性说明
- 本次评测覆盖 3 套精选长程场景、共 15 个 SMR 探针与 13 道 DQA 题，每题单次采样（`trials = 1`），且主回答与盲评裁判复用同一模型家族（虽做了身份盲评与精确 span 核验，仍存在单模型偏好与小样本方差）。结论适用于识别**架构机制差异与工程成本数量级**，不应直接等同于千题级公开基准统计显著性。

## 取舍与结论

### 哪个方案更好？——不是非此即彼，而是取决于场景与规模
1. **短中期、规则明确的工程协作（类似 Claude Code 日常开发）→ 传统分层可读画像（`memory-profile`）胜在性价比**：
   - 在 30 轮以内的清晰规范场景里，`Profile` 与 `MindMem` 均达到 **100% SMR & 100% DQA**，但 `Profile` 在线召回仅 **2 ms**、总 Token 不到 MindMem 的 **43%**，实现极简、完全透明可读。
2. **多项目高噪长程、隐式复杂约束叠加、或强关系演化场景 → `MindMem` 胜在上限与稳定性**：
   - MindMem 在全部 13 道记忆 SMR 上拿到 **92.31%**（领先 `Profile` 与 `Oracle` 各 **+7.69 pp**），把 `Know → Use Gap` 直接砍半（**15.38 pp → 7.69 pp**），并在 **11 个探针**上实际触发了溯源指针反查补回跨词法鸿沟的原始情节。
   - 核心杀手锏不是“存得更多”，而是**两件事**：① 状态槽保留 `scope` 与 `provenance` 指针不丢细节；② 在线 `thinking` 在主生成前先帮主模型消解了“已有事实 vs. 隐含约束”的冲突（如 `lh-smr-03`）。

### 面向 Harnevo 晋升主干的推荐演进架构（Hybrid Best-of-Both-Worlds）
暂不直接把高延迟的“全量每轮 Mind 调用”作为 Harnevo 默认基线，建议下一阶段采纳**双层融合方案**：
1. **存储层采纳 MindMem 的可读结构化状态槽 + 溯源指针（零向量化）**：以纯 JSON/Markdown 文件维护带 `scope`、`status(active/superseded/closed)` 和 `sourceEpisodeIds` 的记忆库，彻底避免传统画像覆写丢情境与无法溯源的硬伤。
2. **在线召回层做“快慢双路径路由”**：
   - **默认快路径（2 ms，0 额外 Token）**：常规明确任务直接加载精简活跃硬约束索引 + 词法初筛，保持 Claude Code 级的流畅体验；
   - **按需慢路径（Mind 主动推理 + 溯源反查）**：仅在长程高噪库膨胀、隐式指代/情绪冲突或显式开启 `--memory mindmem` 时触发，未来还可将 Mind 替换为本地/极速轻量小模型（如 2B 级），将延迟从 ~1.9s 压至 <500ms、成本降一个数量级。
