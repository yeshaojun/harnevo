# .changes

This directory stores machine-readable context for AI-assisted development.

Use it to preserve intent:

- `issues/`: feature breakdown and acceptance criteria.
- `work-reports/`: implementation, debugging, and acceptance-criteria progress for one issue.
- `intents/`: per-commit or per-change intent records.
- `merge-reports/`: merge/rebase conflict reports.
- `test-reports/`: risk-based test plans and results.
- `qa/`: test design suite artifacts.
  - `qa/req-analysis/`: test-oriented requirement analysis and REQ baselines.
  - `qa/blackbox/`: black-box test case sets with coverage reports.
  - `qa/whitebox/`: white-box walkthrough reports.
  - `qa/exec/`: interactive or scripted execution reports and evidence.
  - `qa/knowledge/`: long-lived project QA knowledge (historical bug lists, DB notes). Never archived with issues.
- `pr/`: PR body drafts.
- `personal/`: attributed, contextual review sources; see `personal/README.md`. Recorder identity is not decision ownership. Never archived with issues.
- `session-notes/`: lightweight AI session decisions, implementation reasoning, rejected approaches, and merge-preserve notes.
- `archive/`: completed Loctek records moved out of active context.
- `adr/`: architecture decisions.
- `releases/`: release notes and rollback plans.

Do not keep one shared mutable file for all changes. Prefer one small file per issue, change, merge, or test run.

Issues that declare `acceptance_mode` link a passing `acceptance_report` before closing. `node tools/loctek/validate-acceptance.mjs` checks the link and required results; it does not run product tests.

Normal AI work should read active directories only. Do not read `archive/` unless tracing historical decisions.

## OpenSpec Compatibility

If this project also uses OpenSpec, treat it as a sibling workflow:

- Read `openspec/specs/` as the behavior baseline.
- Read active `openspec/changes/<change>/proposal.md`, `design.md`, `tasks.md`, and `specs/` as supplemental context.
- Do not read `openspec/changes/archive/` by default.
- Do not copy OpenSpec content into `.changes/`; keep the two systems separate.

## Session Notes

When an AI tool is not actively updating a work report, record important user decisions in:

```text
.changes/session-notes/YYYY-MM-DD-<branch-or-topic>.md
```

Keep notes short:

- user decision
- implementation reasoning
- rejected alternatives
- behavior that must be preserved during merge
- related issue or branch

Never store secrets, credentials, private customer data, or long raw transcripts.

## Archive

After an issue is complete or a branch is merged, dry-run archive first:

```bash
node tools/loctek/archive.mjs . --issue ISSUE-001 --dry-run
node tools/loctek/archive.mjs . --branch feature/example --dry-run
node tools/loctek/archive.mjs . --from-merge-report .changes/merge-reports/report.md --dry-run
```

If the dry-run result only includes completed work, run the same command without `--dry-run`.

If records are mixed or uncertain, do not auto archive. Leave a clear manual command in the merge or test report.

If Loctek records appear deleted after commit, check ownership first:

```bash
node tools/loctek/check-permissions.mjs
sudo chown -R "$(id -u):$(id -g)" .changes tools/loctek
```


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


---

## Loctek Feature Checkpoints v1

针对没有正式 PRD 但包含关键交互、接口字段或样式细节的功能，以及同一模块反复出现（修复 ≥ 2 次）的缺陷，使用 `.changes/qa/checkpoints/chk-NNN-*.md`（`CHK-*`）作为轻量可回归契约，防止后续多人或 AI 修改时静默破坏细节。

### 1. 开发完成与验收通过时主动提议沉淀

- 当本轮刚刚完成一个**用户可见功能**（含明确接口必返字段、页面必显字段、交互终态或防遮挡/排版约束），或刚修完一个**重复性问题（同类问题修复 ≥ 2 次）**，且开发者已验证通过（或准备提交）时：
  - AI 应主动整理 3~5 条精简检查点草稿（按 `[API]` / `[UI]` / `[ACTION]` / `[STYLE]` 分类，并绑定受保护目录 `paths`），询问开发者是否写入检查清单；
  - 经开发者确认后，调用 `node tools/loctek/record-checkpoint.mjs . --feature "..." --path "..." --check-item "[API] ..." ...` 写入 `.changes/qa/checkpoints/`；开发者拒绝或属于临时实验代码时不写入。
- 页面字段与接口数据优先写确定性 `[API]` / `[UI]` 断言；对布局/遮挡/视觉敏感的页面，可提示开发者或浏览器工具保存关键基准截图到 `.changes/qa/checkpoints/baselines/` 并通过 `--baseline` 关联。

### 2. 需求合理变更时同步更新检查项（避免过时噪音）

- 修改代码或准备提交前，先运行 `node tools/loctek/match-checks.mjs . --files <改动文件>`（或 `--staged`）检查是否命中已有 `CHK-*`：
  - 若改动破坏了 `CHK-*` 且并非预期 → 视为回归，先修代码再提交；
  - 若本次属于**有意的需求变更或页面改版** → 主动告知开发者哪条 `CHK-*` 与新行为冲突，经确认后原地更新该检查点，并与业务代码放在**同一次提交**中留痕：
    - 增量调整：`node tools/loctek/record-checkpoint.mjs . --id CHK-001 --update --add-check "[UI] ..." --remove-check "旧字段"`
    - 功能下线或被新方案替换：`node tools/loctek/record-checkpoint.mjs . --id CHK-001 --update --status superseded --superseded-by CHK-002`（或 `--status deprecated`）
- `match-checks.mjs` 仅召回 `status: active` 的检查点，已废弃/已替代条目保留历史可追溯，不会产生误报噪音。
