## Why

此前 `tools-readonly` 将 `ctx.tools` 槽位与单个 `read_file` 硬编码耦合，无法动态插拔新工具，也缺少完整 Coding Agent 核心原语。用户确认落地独立的 `ToolRegistry` 动态注册与路由层，并按 1A/2A/3A 方案补齐黄金 6 原语（`read_file` 分页、`glob`、`grep`、`write_file`、4 级容错 `edit_file`、`bash` + 高危拦截中间件），同时保持默认只读安全与显式 `--mode coding` 切换。

## What Changed

- **Tool Registry（`src/plugins/tool-registry/`）**：实现内核 `ToolRuntime` 并挂载至 `ctx.tools`（内核零改动）；支持 Cordis 作用域热插拔与自动回收、洋葱中间件、`eager/deferred` 延迟可见性、按实际入参 Fail-Closed 并发评估、统一出口脱敏/UTF-8 裁剪与共享工作区路径守卫（含祖先目录 `realpath` 校验防软链目录逃逸写入）。
- **黄金 6 原语独立插件**：升级 `tool-read-file`（行号分页），新增 `tool-glob`、`tool-grep`、`tool-write-file`、`tool-edit-file`（4 级渐进容错 + 唯一性底线）与 `tool-bash`（进程组超时/取消强杀、敏感环境变量过滤 + `middleware-bash-safety` 高危命令拦截）；下线旧 `tools-readonly`。
- **双模式 Recipe 与 CLI/Web 切换**：`recipes/read-only` 挂载只读三件套；新增 `recipes/coding` 挂载全部 6 工具 + 高危拦截中间件；CLI 与 Web 新增显式 `--mode read-only | coding` 切换与真实工具展示。

## Files Changed

```text
A	.changes/intents/main/2026-12-23T15-08-00-000Z-intent.md
A	.changes/session-notes/2026-12-23-core-tools.md
A	.changes/session-notes/2026-12-23-tool-registry.md
M	README.md
M	docs/ARCHITECTURE.md
A	docs/notes/06-tool-registry.md
A	docs/notes/07-core-tools.md
M	docs/notes/README.md
M	docs/project/PROGRESS.md
M	slides/README.md
M	src/cli/args.ts
M	src/cli/cli.test.ts
M	src/cli/runner.ts
A	src/plugins/tool-bash/*
A	src/plugins/tool-edit-file/*
A	src/plugins/tool-glob/*
A	src/plugins/tool-grep/*
A	src/plugins/tool-read-file/*
A	src/plugins/tool-registry/*
A	src/plugins/tool-write-file/*
D	src/plugins/tools-readonly/index.ts
A	src/recipes/coding/*
M	src/recipes/read-only/index.ts
M	src/web/{types,session-manager,server,ui/html,ui/client}.ts
```

## Related Issues

无独立 Issue，关联阶段目标 `G-01` 直接提交。

## Multi-Issue Reason

N/A

## Behavior To Preserve

- `src/kernel/` 零改动且极薄，跨模块仅经目录 `index.ts` 暴露。
- 默认 `harnevo` / `chat` / `run` 守住 `read-only` 安全模式，不静默启用写入或命令执行；仅在显式 `--mode coding` 时激活编码模式。
- `ToolRegistry` 保持 Cordis 自动回收、重名拦截、出口脱敏与无乱码 UTF-8 裁剪及取消透传；文件工具共用 `workspace-guard`；`edit_file` 守住多处命中拒绝盲改底线；`bash` 剥离敏感环境变量并在超时返回 `unknown`。

## Validation

- `corepack pnpm@8.15.9 typecheck`、`test`（14 文件 78 条全绿）、`build` 全部通过（含 `recipes/coding` 端到端 6 步工具闭环与高危拦截测试）。
- 敏感凭证扫描 0 命中；Loctek 权限、L0 路径检查、intent/个人/知识/进度文档校验与 `git diff --cached --check` 全部通过。

## Risks

- `recipes/coding` 具备真实文件修改与命令执行能力，`middleware-bash-safety` 为规则层第一道防线而非 OS 容器沙箱；真实付费模型下的编码任务待用户在本地实测验证。

## Rollback Plan

`git revert <commit>` 即可回退本提交并恢复原 `tools-readonly` 基线，随后重新执行 `corepack pnpm@8.15.9 build` 同步全局 `harnevo` 产物；不影响本地 `.env` 与 `runs/*.jsonl`。

## Loctek Records

- Intent: `.changes/intents/main/2026-12-23T15-08-00-000Z-intent.md`
- Session Notes: `.changes/session-notes/2026-12-23-tool-registry.md`, `.changes/session-notes/2026-12-23-core-tools.md`
- Notes: `docs/notes/06-tool-registry.md`, `docs/notes/07-core-tools.md`
