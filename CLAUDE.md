# Claude Project Instructions

开始任务前先阅读根目录 [AGENTS.md](AGENTS.md)，按其中的核心开发规范工作；本文件保留 Claude 的 Loctek 入口规则，不另行复制核心规范。

本项目使用 Loctek Spec。保持工作流轻量，但必须保留意图，确保 AI 辅助的合并不会丢失行为。

## 1. Loctek Spec 工作流

- 使用活跃的 `.changes` 记录处理当前工作：`issues`、`work-reports`、`intents`、`test-reports`、`merge-reports`、`pr`、`session-notes`。
- 默认不读取 `.changes/archive`；只有用户要求追溯历史时才读取。
- 复杂任务开始前，检查 `.changes/issues/` 和 `.changes/work-reports/` 了解当前活跃工作。
- 不确定某项行为是否已有记录时，先搜索 `.changes/` 目录。

**记录用户决策与实现方式是必须履行的义务，不是可选的。**

当用户做出以下任何决策时，必须写入 `.changes/session-notes/YYYY-MM-DD-<branch-or-topic>.md`：

- **业务规则变更**：如权限调整、数据范围变更、流程改动
- **技术选型**：如选择某种算法、数据库方案、通信协议
- **架构调整**：如新增模块、拆分服务、接口契约变更
- **安全策略**：如 RBAC 规则、数据脱敏、审计要求
- **性能策略**：如超时阈值、缓存策略、降级方案

记录内容必须包含：

1. **决策背景**：用户面临的问题或需求
2. **用户决策**：用户明确选择的方案
3. **实现方式**：具体怎么做的，关键代码位置
4. **替代方案（已排除）**：考虑过但未采纳的方案及原因
5. **已知限制**：当前实现不覆盖的场景或技术债务
6. **影响面**：哪些模块/功能受影响
7. **回滚计划**：如何回滚，需要修改什么

**提交与合并时必须遵守：**

- 提交时使用 Loctek intent，确保 commit 携带变更上下文。
- 合并时先读取 intent / work report / session notes，理解双方意图后再解决冲突。
- 不要因为代码层面"能合并"就丢弃 Loctek 记录中的行为约束。

**禁止只记录结论不记录推理过程；禁止把决策淹没在代码注释中；禁止记录 secrets；禁止凭记忆事后补录。**

## 2. 工作完成后

- 使用 `loctek-commit` 提交（如果可用）。
- 使用 `loctek-merge` 合并（如果可用）。
- 使用 `loctek-test` 验证（如果可用）。
- 工作完成后，先 dry-run 归档。如果自动归档不安全，解释原因并给出精确的 `node tools/loctek/archive.mjs ... --dry-run` 命令供人工审核。

## 3. OpenSpec 协作

如果仓库里同时有 `openspec/`，把它当作并行的规格层：

- 读取 `openspec/specs/` 作为当前行为基线。
- 读取活跃 `openspec/changes/<change>/proposal.md`、`design.md`、`tasks.md`、`specs/` 作为补充上下文。
- 默认不读取 `openspec/changes/archive/`。
- 不要把 OpenSpec 产物复制进 `.changes/`。
- OpenSpec 负责规格演进，Loctek 负责执行过程、提交意图和合并安全。


---

## Loctek Personal Records v1

在现有 work report 或 session note 记团队事实；有学习价值的决定、方案取舍、提示词及复现/验证经验，再写个人关联记录。记录格式和命令见 `.changes/personal/README.md`。不要为每次“继续”、每条工具调用或常规检查建记录。

- 每条分别标注参与者、提出者、决策人、确认状态、证据和结果。Git 配置/提交作者只作记录者线索，不证明当前用户身份或决策归属；多人内容不能整体归到一个人。
- 用户原话、AI 总结、AI 建议分别保存。只有明确的用户确认及其来源才标为已确认；执行了 AI 方案、提交了代码、用户说“继续”，均不能自动证明具体取舍已确认。身份未知就标未知，继续任务。
- 提示词结合当时目标、前后文、定位到的原因和实测结果理解；原话不改写覆盖。短提示词可能已承接完整上下文，不按长度评优劣。改写是 AI 建议，附适用条件；未验证的根因/结果保持待验证。
- 个人记录只引用相关共享文档和必要原话，不复制整段聊天，不读 agent 私有会话数据库，不写密钥或敏感客户数据。更正归属/结果时新增记录，以 `supersedes` 关联旧记录。
- 使用 `node tools/loctek/record-personal.mjs . --input <临时输入文件>` 写入，完成前运行 `node tools/loctek/record-personal.mjs . --check`。缺少工具时在当前工作记录写相同归属字段与来源，说明待补个人记录，不阻塞开发。
- `.changes/personal/` 长期保留，不随 issue 归档。只读取本任务关联的记录；团队工程文档仍是实施和验收依据。个人记录是复盘输入，不表示已完成每日汇总或已证明个人能力提升。


---

## Loctek Knowledge & Progress v1

即使没有创建 `.changes/issues/`（例如直接对话修 Bug、做性能优化或小改动），也应把值得复用的经验与项目进展沉淀下来；不要强迫所有小修小改都先走 `loctek-issue`。仅在跨多天/多人大需求、根因不明需多轮排查的复杂线上 Bug、或需严格界面验收留证时，轻提示用户可先用 `loctek-issue`。

### 1. 给人看的独立文档（默认 `docs/project/`）

- `GOALS.md`：项目目标真源（按 `### [G-01] 标题` 组织，每阶段建议保持 2~5 个结果导向目标，涵盖业务交付、架构演进、性能/缺陷治理）。若仍为默认模板，AI 可读 `README` / 架构文档 / `openspec/` / 最近 `git log` 反推草稿请用户确认；开发中若「计划外修复与优化」连续出现 2~3 次同类专项提交，AI 可顺手提议升格为新目标。
- `PROGRESS.md`：由 `node tools/loctek/sync-docs.mjs .` 自动汇总（兼容 Issue 与无 Issue 直提 Commit），勿手动改写自动生成区。
- `DECISIONS.md`：从 `.changes/adr/` 自动生成，只呈现“问题 + 决策方案 + 来源”。
- `PITFALLS.md`：从 `.changes/qa/knowledge/` 自动生成，只呈现“问题 + 解决方案 + 来源”。

### 2. 直接对话 / Commit / Merge 的双模式沉淀

当解决了一个容易再犯的共性 Bug，或用户拍板了一项重要技术/业务决策（含合并冲突取舍）时，按 `.changes/config.yml` 中的 `knowledge.promotion_mode`（默认 `hybrid`）处理：

- **直接沉淀并告知**（`hybrid` 下高置信度项，或 `auto` 模式）：用户已明确确认的决策、已验证的典型共性坑 → 调用 `node tools/loctek/record-knowledge.mjs` 写入 `.changes/adr/` 或 `.changes/qa/knowledge/`，并运行 `node tools/loctek/sync-docs.mjs .` 刷新人类文档，然后在回复中明确告知“已沉淀 xxx（文件路径 + 一句话摘要），如需修改或撤销请告诉我”。
- **给出推荐并询问**（`hybrid` 下高影响/边界模糊项，或 `ask` 模式）：需要设为 `check_level: commit` 强制检查、带 `auto_rule` 自动拦截，或拿不准是否算共性问题时 → 先给出“问题 + 方案 + 触发路径”推荐草稿，待用户确认后再写入。
- **准入门槛**：一次性笔误或已完全由单测兜底的单点 Bug 不沉淀，保持人类手册精简高信噪比。

### 3. 提交前分层检查与进度更新

- `loctek-commit` 默认执行 L0 脚本（含 `node tools/loctek/match-checks.mjs` 路径精准匹配）+ L1 轻量白盒走查（只看 diff，快速核对空值边界、逻辑回归、安全红线、明显性能/资源坑与 L0 命中项，并通过 `--review-note` 留痕；WIP 进度提交可用 `--fast` 跳过 L1）。完整白盒走查交给里程碑节点的 `loctek-test-review`（L2）。
- 即使没有关联 Issue，提交时也应关联 `GOALS.md` 中的目标（`--goal G-xx`）和一句话进展（`--progress-note`），并同步刷新 `PROGRESS.md`。
