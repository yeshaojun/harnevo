## Why

建立实验性 Agent Harness 项目文档与协作基础，并按用户要求发布到 GitHub。

## What Changed

新增项目定位、架构草案、路线图和实验模板；接入 Loctek 记录、校验脚本与 PR workflow；修复中文 intent 标题误判。保留运行时未实现、技术栈未确定的范围。

## Files Changed

```
A	.changes/README.md
A	.changes/adr/.gitkeep
A	.changes/archive/.gitkeep
A	.changes/config.yml
A	.changes/init-report.md
A	.changes/intents/.gitkeep
A	.changes/intents/2026-12-12-loctek-init.md
A	.changes/issues/.gitkeep
A	.changes/merge-reports/.gitkeep
A	.changes/personal/.gitkeep
A	.changes/personal/README.md
A	.changes/pr/.gitkeep
A	.changes/qa/blackbox/.gitkeep
A	.changes/qa/exec/.gitkeep
A	.changes/qa/knowledge/.gitkeep
A	.changes/qa/req-analysis/.gitkeep
A	.changes/qa/whitebox/.gitkeep
A	.changes/releases/.gitkeep
A	.changes/session-notes/.gitkeep
A	.changes/session-notes/2026-12-12-loctek-init.md
A	.changes/session-notes/_template.md
A	.changes/test-reports/.gitkeep
A	.changes/work-reports/.gitkeep
A	.cursor/rules/loctek.mdc
A	.github/pull_request_template.md
A	.github/workflows/loctek-intent-check.yml
A	.gitignore
A	.gitmessage
A	AGENTS.md
A	CLAUDE.md
A	CODEOWNERS
A	CONTRIBUTING.md
A	LICENSE
A	README.md
A	docs/ARCHITECTURE.md
A	docs/PROJECT.md
A	docs/ROADMAP.md
A	experiments/README.md
A	tools/loctek/archive.mjs
A	tools/loctek/check-permissions.mjs
A	tools/loctek/collect-context.mjs
A	tools/loctek/hooks/commit-msg
A	tools/loctek/install-git-hooks.mjs
A	tools/loctek/record-personal.mjs
A	tools/loctek/validate-acceptance.mjs
A	tools/loctek/validate-intent.mjs
```

## Related Issues

- TODO

## Multi-Issue Reason

N/A

## Behavior To Preserve

TODO

## Validation

权限、intent、acceptance、个人记录检查通过；初始化时脚本语法及归档 dry-run 通过，中文标题正反例验证通过。无 Harness 运行时测试；远端 CI 未验证。

## Risks

新增 .github workflow 尚未远端验证；CODEOWNERS 为示例团队，分支保护与 hook 未配置。用户明确授权首次提交并推送，使用普通推送保留远端历史。

## Rollback Plan

TODO

## Loctek Records

- Intent: .changes/intents/main/2026-12-12T13-16-25-826Z-intent.md
