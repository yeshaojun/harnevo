# Loctek Init Report

Created at: 2026-12-12T13:10:27.651Z
Repository: .

## Created

- .changes
- .changes/issues
- .changes/issues/.gitkeep
- .changes/work-reports
- .changes/work-reports/.gitkeep
- .changes/intents
- .changes/intents/.gitkeep
- .changes/merge-reports
- .changes/merge-reports/.gitkeep
- .changes/test-reports
- .changes/test-reports/.gitkeep
- .changes/pr
- .changes/pr/.gitkeep
- .changes/session-notes
- .changes/session-notes/.gitkeep
- .changes/personal
- .changes/personal/.gitkeep
- .changes/archive
- .changes/archive/.gitkeep
- .changes/adr
- .changes/adr/.gitkeep
- .changes/releases
- .changes/releases/.gitkeep
- .changes/qa/req-analysis
- .changes/qa/req-analysis/.gitkeep
- .changes/qa/blackbox
- .changes/qa/blackbox/.gitkeep
- .changes/qa/whitebox
- .changes/qa/whitebox/.gitkeep
- .changes/qa/exec
- .changes/qa/exec/.gitkeep
- .changes/qa/knowledge
- .changes/qa/knowledge/.gitkeep
- .changes/personal/README.md
- tools/loctek
- tools/loctek/record-personal.mjs
- .changes/config.yml
- .changes/README.md
- .changes/session-notes/_template.md
- .gitmessage
- .github
- .github/pull_request_template.md
- .github/workflows
- .github/workflows/loctek-intent-check.yml
- AGENTS.md (appended Loctek rules)
- CLAUDE.md
- .cursor/rules
- .cursor/rules/loctek.mdc
- AGENTS.md (appended Loctek rules)
- CLAUDE.md (appended Loctek rules)
- .cursor/rules/loctek.mdc (appended Loctek rules)
- .changes/README.md (appended Loctek rules)
- CODEOWNERS
- tools/loctek/validate-intent.mjs
- tools/loctek/validate-acceptance.mjs
- tools/loctek/collect-context.mjs
- tools/loctek/check-permissions.mjs
- tools/loctek/archive.mjs
- tools/loctek/install-git-hooks.mjs
- tools/loctek/hooks
- tools/loctek/hooks/commit-msg

## Skipped Existing Files

- None

## Personal Review Upgrade

Personal records: .changes/personal/README.md
Check: node tools/loctek/record-personal.mjs . --check
Existing templates and workflows are preserved. If the existing workflow was skipped, add the check above to the project CI. Existing session/work templates follow the appended personal attribution rules. This supplies review sources, not automatic daily summaries.

## Permission Check

- Permission check passed for .changes and tools/loctek.

## OpenSpec Compatibility

- No openspec/ directory detected.

## Next Steps

本地接入补充（2026-12-12）：配置项目名已设为 `harnevo`，README、贡献指南与路线图已同步。生成的 intent 校验器存在中文标题 `\b` 误判，已修复为完整标题行匹配，并验证正确标题通过、缺失与错误标题被拒绝。权限、intent、acceptance、个人记录与归档 dry-run 检查通过；后两类记录当前均为空（acceptance 与个人记录各 0 条）。Git hook 未安装，CODEOWNERS 需替换示例团队，远端 CI 和分支保护未验证。详细记录见 `.changes/session-notes/2026-12-12-loctek-init.md`。

- Review .changes/config.yml.
- Run: node tools/loctek/check-permissions.mjs
- Run: node tools/loctek/install-git-hooks.mjs
- Ask AI tools to follow AGENTS.md, CLAUDE.md, or .cursor/rules/loctek.mdc and record important decisions in .changes/session-notes/.
- Configure branch protection so CI must pass before merging.
- Ask an agent to use $loctek-issue for the first feature breakdown.
