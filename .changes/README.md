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
