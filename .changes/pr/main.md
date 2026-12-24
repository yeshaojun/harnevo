## Why

实测中用户提问“目录下有哪些文件”消耗 23,045 Token 触发 `budget_exceeded` 且无输出。白盒轨迹定位出 4 个叠加根因：`glob` 未剪枝 `dist/` 导致 183 行编译产物占满截断线并在后续 5 轮反复计费；缺少 `list_dir` 导致模型盲猜顶层文件夹；旧 `dist/plugins/tools-readonly/` 未清理误导模型；`dir: ""` 被参数校验打回。

## What Changed

- 在共享守卫 `workspace-guard.ts` 新增 `isSearchIgnoredDirectoryName`（默认剪枝 `dist`/`build`/`coverage`/`out`/`target`/`__pycache__`），并与安全禁区解耦。
- 新增独立只读工具插件 `src/plugins/tool-list-dir/`，单层清晰列举目录（带 `/`）与文件，并同时挂载进 `recipes/read-only` 与 `recipes/coding`。
- 优化 `glob` 与 `grep` 默认剪枝构建产物，并将 `dir: ""` / `path: ""` 宽容归一化为根目录 `.`。
- `package.json` 的 `build` 脚本在 `tsc` 前先清理旧 `dist/`，杜绝残留已删模块的幽灵产物；补齐回归测试与 `07-core-tools.md` 排障复盘。

## Files Changed

```text
A	.changes/intents/main/2026-12-24T02-52-00-000Z-intent.md
M	docs/notes/07-core-tools.md
M	docs/project/PROGRESS.md
M	package.json
M	src/cli/args.ts
M	src/plugins/tool-glob/glob.ts
M	src/plugins/tool-glob/tool-glob.test.ts
M	src/plugins/tool-grep/grep.ts
M	src/plugins/tool-grep/tool-grep.test.ts
A	src/plugins/tool-list-dir/index.ts
A	src/plugins/tool-list-dir/list-dir.ts
A	src/plugins/tool-list-dir/tool-list-dir.test.ts
M	src/plugins/tool-registry/index.ts
M	src/plugins/tool-registry/workspace-guard.ts
M	src/recipes/coding/coding.test.ts
M	src/recipes/coding/index.ts
M	src/recipes/read-only/index.ts
```

## Related Issues

无独立 Issue，关联阶段目标 `G-02` 直接提交。

## Multi-Issue Reason

N/A

## Behavior To Preserve

- `src/kernel/` 零改动；隐藏目录、敏感文件与符号链接安全禁区保持不变。
- 默认 `read-only` 模式仅挂载只读工具（`read_file`/`list_dir`/`glob`/`grep`），不引入写/执行副作用。
- `list_dir` 绝不泄露 `.env`、`.git`、密钥或工作区外软链条目。

## Validation

- `corepack pnpm@8.15.9 typecheck`、`test`（15 文件 79 条用例全绿）、`build` 全部通过；验证 `dist/plugins/` 已无旧 `tools-readonly` 残留。
- 15 个候选文件敏感凭证扫描 0 命中；Loctek 权限、L0 路径检查、intent/个人/知识/进度文档校验与 `git diff --cached --check` 全部通过。

## Risks

- `package.json` 的 `build` 脚本会在构建前清空 `dist/` 目录，运行中重编需重启本地工作台加载最新产物。

## Rollback Plan

`git revert <commit>` 并重新执行 `corepack pnpm@8.15.9 build` 即可回退本组优化，不影响 `.env` 与 `runs/*.jsonl`。

## Loctek Records

- Intent: `.changes/intents/main/2026-12-24T02-52-00-000Z-intent.md`
- Notes: `docs/notes/07-core-tools.md`
