# Session Note: 记忆模块双方案实现与对照评测（Traditional Profile vs MindMem）

## 决策背景

用户希望为 Harnevo 增加记忆模块，并希望不只是听概念，而是把**传统分层画像 + 定期更新 + 相似度检索**方案与论文 **arXiv:2611.16223v1（MindMem: Mental-State-Driven Memory for Long-Term Character Dialogue）** 提出的**心智状态驱动 + 主动推理 + 溯源链路反查**方案都真实实现一遍，在真实模型与真实多会话评测集上用量化数据与具体案例对比两者优劣。

## 用户决策

用户于 2026-12-29 明确确认了微设计卡的 4 项核心决策旋钮：

1. **状态槽 Schema 与评测场景（通用双场景）**：Schema 设计为可配置；主实验覆盖「工程/个人协作 Agent 精简版（~14 维）」，并额外包含 1 组论文同款长期陪伴/偏好演化场景做横向验证。
2. **初筛检索器（零依赖公平对照）**：采用零外部依赖的 BM25 + 中英文分词 + 时间衰减混合检索；两个方案（Profile 与 MindMem）共用同一初筛检索器与相同证据条目数 cap，严格控制变量且零额外 `.env` 配置。
3. **模型复用策略**：复用 `.env` 现有主模型；Consolidator 与 Mind 推理在模型支持时自动关闭 `thinking` 控制延迟，盲评 Judge 独立评估（要求输出回复中的精确证据 span）。
4. **交付范围与双轨节奏**：先走双轨实验闭环——落地独立插件 `src/plugins/memory-core`、`src/plugins/memory-profile`、`src/plugins/memory-mindmem` 与实验评测目录 `experiments/001-memory-profile-vs-mindmem/`，**零修改 `src/kernel/` 且不改默认 `harnevo` 行为**；待真实数据分出胜负后再决定晋升主干并接入 CLI/Web。

## 实现方式

- `src/plugins/memory-core/`：共享契约（`MemoryProvider`、`EpisodicStore`、`EpisodicRetriever`、`MemoryContextBridge`），提供带 `formatVersion: 1`、脱敏、时间截断（`beforeTurn`）的 JSONL 情节库、中英文 BM25 + 时间衰减混合检索器，以及无侵入包装 `ContextPolicy` 的桥接器（保证模型可见 = 已记录）。
- `src/plugins/memory-profile/`：传统分层用户画像方案（背景 / 偏好 / 反馈 / 长期事实 4 层），支持周期性提取合并覆盖更新 + 被动 Top-K 检索直接拼装注入。
- `src/plugins/memory-mindmem/`：MindMem 方案，支持可配置多维状态槽（`text` + `structured`，带 `provenance` 指针、情境作用域 `scope`、有效状态 `active/superseded/closed`）、异步状态巩固、单步在线 Mind 推理（输出 `{ thinking, selected_slots, selected_episodes }`）、确定性溯源链路反查、非法输出自动降级保护，以及「`thinking` 绝不回写历史事实」的认知防污染约束。
- `experiments/001-memory-profile-vs-mindmem/`：构造双场景多会话长程评测集（工程协作场景 + 论文同款偏好演化陪伴场景），同时评测 DQA、SMR（FR/WC/RR/RoR/PI 适配版）、Know→Use Gap、Recall Miss vs Realization Failure 错误归因、延迟与 Token 成本，并在 `NoMem / Profile / MindMem / Oracle` 四组上运行真实模型对照。

## 替代方案（已排除）

- **直接接入外部 Embedding API / 向量数据库**：当前 `.env` 仅有 Chat Completions 模型，且 `package.json` 零外部存储依赖；引入额外向量服务会破坏零配置复现并引入非必要变量。已在 `memory-core` 预留 `EpisodicRetriever` 接口便于未来替换。
- **一步到位直接修改 CLI / Web 主干**：违背 `AGENTS.md` §10 双轨实验纪律；在实验证明收益与成本前先保持默认基线不变。
- **仅实现 40 维纯角色扮演 Schema**：会脱离 Harnevo 的编码/通用 Agent 定位；通过可配置 Schema 兼顾 Agent 主场景与论文原场景对照。

## 已知限制

- 论文中 Mind 使用了 2,000 条样本 SFT + 200 步 GRPO 微调的 Qwen3.5-2B 专属模型；本实验采用通用主模型（对应论文 Table 4 的 `w/o specialized Mind` 零训练架构验证），反映的是纯架构收益而非 RL 微调极限。
- 初筛检索为 BM25 + 中英文分词 + 时间衰减，而非稠密向量检索；这本身也更能检验 MindMem 在“零字面重叠”场景下依靠状态槽溯源链路绕过词法鸿沟的能力。
- 评测样本量为中等规模精选长程探针，真实模型存在一定方差，报告中须显式披露样本量、模型版本与不确定性。

## 影响面

- 新增：`src/plugins/memory-core/`、`src/plugins/memory-profile/`、`src/plugins/memory-mindmem/`、`experiments/001-memory-profile-vs-mindmem/`。
- 不修改：`src/kernel/`、现有默认 `src/recipes/*`、现有 CLI/Web 默认行为、现有 25 道 Eval 种子任务。

## 回滚计划

全部代码均位于新增独立插件目录与 `experiments/001-memory-profile-vs-mindmem/`，删除对应目录即可 100% 干净回滚，对主干零影响。
