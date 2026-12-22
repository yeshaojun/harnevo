## Why

为 Harnevo 确立面向“可拆分、可重组、可自进化”的 **TypeScript + Cordis** 架构蓝图、“模型可见 = 已记录”的三层轨迹铁律以及防 AI 偷跑的**人机把控闸门**，并优先落地可运行的 Slice 0 CLI 工程脚手架，为后续阶段 1 执行循环与实验迭代提供载体。

## What Changed

- **长期规则与架构决策**：更新 `AGENTS.md`（§1 现状、§3 方案 B 单包按模块目录物理拆分与注释规范、§6 三层轨迹契约、新增 §10 人机把控闸门），新增 `ADR-003`、两份会话决策记录与 1 条个人关联记录；同步 `README.md`、`CONTRIBUTING.md`、`docs/ARCHITECTURE.md`、`docs/PROJECT.md`、`docs/ROADMAP.md`、`docs/PRINCIPLES.md` 与 `slides/README.md`（含轨迹可视化页面规划）。
- **Slice 0 工程脚手架与双模式 CLI**：初始化 `package.json`、`pnpm-lock.yaml`、`tsconfig.json`、`vitest.config.ts`，落地 `src/kernel/`、`src/plugins/probe/`、`src/recipes/baseline/`、`src/cli/` 四个独立模块目录与 9 条行为测试，验证 Cordis v4 依赖门控、可逆副作用回收与 CLI 单次/REPL 优雅退出。

## Files Changed

```text
M	AGENTS.md
M	CONTRIBUTING.md
M	README.md
M	docs/ARCHITECTURE.md
M	docs/PRINCIPLES.md
M	docs/PROJECT.md
M	docs/ROADMAP.md
M	slides/README.md
A	.changes/adr/ADR-003-ts-cordis-trajectory-and-hitl-gate.md
A	.changes/intents/main/2026-12-22T15-31-00-000Z-intent.md
A	.changes/personal/recorder-185fe5aef3e266c6/2026-12-22/afd9a94a-d749-442c-94d9-3991d0c6c8c4.md
M	.changes/pr/main.md
A	.changes/session-notes/2026-12-22-slice0-cli-scaffold.md
A	.changes/session-notes/2026-12-22-ts-cordis-and-hitl-gate.md
A	package.json
A	pnpm-lock.yaml
A	tsconfig.json
A	vitest.config.ts
A	src/cli/args.ts
A	src/cli/cli.test.ts
A	src/cli/index.ts
A	src/cli/runner.ts
A	src/kernel/index.ts
A	src/kernel/types.ts
A	src/plugins/probe/echo-plugin.ts
A	src/plugins/probe/index.ts
A	src/plugins/probe/probe.test.ts
A	src/plugins/probe/service.ts
A	src/recipes/baseline/baseline.test.ts
A	src/recipes/baseline/create-baseline.ts
A	src/recipes/baseline/index.ts
```

## Related Issues

- 无（阶段 0 架构奠基与 Slice 0 脚手架建设，关联 ADR-003）。

## Multi-Issue Reason

N/A

## Behavior To Preserve

- 保留 `AGENTS.md` 中 Loctek Spec 与 Loctek Personal Records v1 全部原文与既有文档结构。
- 坚持方案 B 模块隔离约束：仅通过模块 `index.ts` 出口互引，`src/kernel/` 不依赖外部框架或上层模块。
- 保持 Cordis v4 通过 `appFiber.dispose()` 彻底销毁、REPL 通过异步迭代器在 EOF / `SIGINT` / `/exit` 下必走 `finally` 清理的行为。
- 严格区分用户已确认决策与助手补全的默认细则，不混淆归属。

## Validation

- `pnpm typecheck`：通过（0 错误）。
- `pnpm test`：通过（3 个测试文件、9 条用例全绿）。
- `pnpm dev -- run "ping"` 与管道 REPL 退出冒烟：通过（确认挂载、执行与 Cordis 级联清理）。
- `node tools/loctek/validate-intent.mjs`、`node tools/loctek/validate-acceptance.mjs`、`node tools/loctek/record-personal.mjs . --check`、`git diff --cached --check`：通过。
- 未执行项：真实模型集成测试（Slice 0 未接模型）；Windows 下 `check-permissions.mjs` 存在 `stat.uid === 0` 误报未作为通过依据；远端 CI 待推送验证。

## Risks

- 引入高风险依赖文件 `package.json`、`pnpm-lock.yaml`，其中 `cordis@4.0.0-rc.16` 为候选版，后续升级正式版需复跑契约测试。
- `.env.example` 因命中 `.changes/config.yml` 的 `.env.*` 拦截规则未纳入本次提交。
- 尚未包含 Main Loop、真实工具、模型适配与轨迹文件落盘实现。

## Rollback Plan

执行 `git revert <commit>` 即可回滚全部 Slice 0 脚手架、ADR-003、文档同步与本次 intent；个人关联记录如需更正归属应新增 `supersedes` 记录而非覆写历史。

## Loctek Records

- Intent: `.changes/intents/main/2026-12-22T15-31-00-000Z-intent.md`
- ADR: `.changes/adr/ADR-003-ts-cordis-trajectory-and-hitl-gate.md`
- Session Notes: `.changes/session-notes/2026-12-22-ts-cordis-and-hitl-gate.md`, `.changes/session-notes/2026-12-22-slice0-cli-scaffold.md`
- Personal Record: `.changes/personal/recorder-185fe5aef3e266c6/2026-12-22/afd9a94a-d749-442c-94d9-3991d0c6c8c4.md`
