# Loctek Init Report

Created at: 2026-12-23T10:19:05.101Z
Repository: .

## Created

- AGENTS.md (appended Loctek rules)
- CLAUDE.md (appended Loctek rules)
- .cursor/rules/loctek.mdc (appended Loctek rules)
- .changes/README.md (appended Loctek rules)
- tools/loctek/record-knowledge.mjs
- tools/loctek/match-checks.mjs
- tools/loctek/sync-docs.mjs
- docs/project
- docs/project/GOALS.md
- docs/project/PROGRESS.md
- docs/project/DECISIONS.md
- docs/project/PITFALLS.md

## Skipped Existing Files

- .changes/issues/.gitkeep
- .changes/work-reports/.gitkeep
- .changes/intents/.gitkeep
- .changes/merge-reports/.gitkeep
- .changes/test-reports/.gitkeep
- .changes/pr/.gitkeep
- .changes/session-notes/.gitkeep
- .changes/personal/.gitkeep
- .changes/archive/.gitkeep
- .changes/adr/.gitkeep
- .changes/releases/.gitkeep
- .changes/qa/req-analysis/.gitkeep
- .changes/qa/blackbox/.gitkeep
- .changes/qa/whitebox/.gitkeep
- .changes/qa/exec/.gitkeep
- .changes/qa/knowledge/.gitkeep
- .changes/personal/README.md
- tools/loctek/record-personal.mjs
- .changes/config.yml
- .changes/README.md
- .changes/session-notes/_template.md
- .gitmessage
- .github/pull_request_template.md
- .github/workflows/loctek-intent-check.yml
- AGENTS.md
- CLAUDE.md
- .cursor/rules/loctek.mdc
- AGENTS.md
- CLAUDE.md
- .cursor/rules/loctek.mdc
- .changes/README.md
- CODEOWNERS
- tools/loctek/validate-intent.mjs
- tools/loctek/validate-acceptance.mjs
- tools/loctek/collect-context.mjs
- tools/loctek/check-permissions.mjs
- tools/loctek/archive.mjs
- tools/loctek/install-git-hooks.mjs
- tools/loctek/hooks/commit-msg

## Knowledge & Human Docs Upgrade

Human-readable docs directory: docs/project/ (GOALS.md, PROGRESS.md, DECISIONS.md, PITFALLS.md)
Knowledge check: node tools/loctek/record-knowledge.mjs . --check
Preflight matcher: node tools/loctek/match-checks.mjs . --staged
Docs sync: node tools/loctek/sync-docs.mjs .

## Personal Review Upgrade

Personal records: .changes/personal/README.md
Check: node tools/loctek/record-personal.mjs . --check
Existing templates and workflows are preserved. If the existing workflow was skipped, add the check above to the project CI. Existing session/work templates follow the appended personal attribution rules. This supplies review sources, not automatic daily summaries.

## Permission Check

- Permission check passed for .changes and tools/loctek.

## OpenSpec Compatibility

- No openspec/ directory detected.

## Next Steps

- Review .changes/config.yml.
- Run: node tools/loctek/check-permissions.mjs
- Run: node tools/loctek/install-git-hooks.mjs
- Ask AI tools to follow AGENTS.md, CLAUDE.md, or .cursor/rules/loctek.mdc and record important decisions in .changes/session-notes/.
- Configure branch protection so CI must pass before merging.
- Ask an agent to use $loctek-issue for the first feature breakdown.
