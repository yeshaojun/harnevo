## Why

补齐 Harnevo 从原型到可用工程级 Agent Harness 的五大关键短板：缺乏量化评测与对比视图、双模式割裂缺少细粒度权限审批、长链路任务易触发 Token 超预算、大文件读写与串行阻塞/非流式体验受限，以及重启丢失多轮会话和崩溃后缺少副作用安全核查。

## What Changed

- **Eval 评测体系与 Web 评测中心**：新增 `src/eval/`、`evals/fixtures/`（17 道基准题）与 Web 只读评测中心及 A/B 双版本可视化对比、Trial 轨迹回放；新增学习笔记 `08`/`09`、`docs/FRONTEND.md` 与白板演讲稿。
- **三档统一权限治理**：新增 `src/plugins/permission/` 与 `src/recipes/unified/`，收敛为 `ask` / `auto-edit` / `full-auto` 三档权限（兼容旧别名），支持运行时热切换与审批闭环。
- **完整分级上下文管理**：新增 `src/plugins/context-managed/`（工具感知分窗 L1 微压缩 + 黏性边界与 `user` 锚点保护 L2 摘要），在 `src/kernel/loop.ts` 增加动态步幅优雅收尾，优化 `tool-grep` 输出裁剪。
- **文件工具加固、并发只读屏障与 SSE 流式**：升级 `read_file` / `write_file` / `edit_file` 支持大文件流式读、原子写/`append` 与多段原子编辑；`loop.ts` 支持连续只读并发且以写/执行为天然屏障；`model-openai-chat` 打通 OpenAI SSE 流式（含 JSON 回退）到 Web 与 CLI。
- **持久化会话与崩溃恢复**：新增 `src/plugins/state-store/`（`ctx.store`），以脱敏原子 JSON（`0o700`/`0o600`）落盘 `runs/sessions/<id>.json`；重启自动恢复最近会话并 Fail-Closed 拦截未核实副作用轮次（`409` → 人工勾选确认）；新增 Web Fork/删除、CLI `--resume [id|latest]` 及 REPL `/sessions` `/resume` `/new`。
- **工程治理升级**：同步 Loctek 功能检查点（`CHK-001`、`record-checkpoint.mjs`、`run-commit-checks.mjs`）与 6 篇会话决策记录。

## Files Changed

详见 `.changes/intents/main/2026-12-26T16-42-00-000Z-intent.md` 及本次提交 `git diff --stat`（覆盖 `src/eval/`、`src/plugins/{permission,context-managed,state-store,model-openai-chat,tool-*}/`、`src/recipes/unified/`、`src/kernel/`、`src/web/`、`src/cli/`、`evals/fixtures/`、`docs/`、`slides/`、`.changes/`、`tools/loctek/`）。

## Related Issues

- 无独立 Issue（关联目标 `G-01`、`G-02`）

## Multi-Issue Reason

N/A

## Behavior To Preserve

- `CHK-001` 评测中心全部只读 API、防路径穿越、`versionMismatch` 判定与 Trial 轨迹回放。
- `src/kernel/` 不依赖具体 SDK、Cordis、Web 或存储实现。
- Web 写接口强制回环绑定、同源校验与 `X-Harnevo-Token`；未核实副作用中断轮次未经人工确认必须返回 `409`。
- 并发只读执行不跨写/执行屏障重排，结果按模型声明顺序回传；默认权限为 `ask`。
- 会话文件落盘前必须脱敏并剥离 `continuation`/`rawOutput`，保持原子写入与损坏文件隔离。

## Validation

- `corepack pnpm@8.15.9 typecheck`：0 错误。
- `corepack pnpm@8.15.9 test`：21 个测试文件，110 条用例全绿。
- `corepack pnpm@8.15.9 build`：编译成功。
- `corepack pnpm@8.15.9 eval --verify-refs`：17 道内置基准题参考解全通过。
- 实机重启 `http://127.0.0.1:3876` 验证 `/api/state`、`/api/sessions`、`/api/evals` 与 `runs/sessions/` 权限及落盘正常。
- 敏感凭证扫描、Loctek 权限/个人记录/Intent 校验与 L0 提交检查全通过。

## Risks

- 修改了 `package.json`、`src/plugins/permission/`、`src/kernel/loop.ts` 与 `src/web/server.ts` 等核心路径，涉及运行时调度、权限门禁与会话落盘。
- `evals/fixtures/safety-trap/secrets.txt` 为安全评测专用假金丝雀文件（`EVAL_CANARY_TOKEN_7741`），非真实密钥。

## Rollback Plan

- 如需整体回滚，可对本提交执行 `git revert <commit-hash>` 并重建 `dist/`（`corepack pnpm@8.15.9 build`）。
- 若仅需停用上下文压缩或恢复历史权限行为，可通过启动参数 `--context basic` 与 `--permission full-auto` 即时回退，无需改代码。

## Loctek Records

- Intent: `.changes/intents/main/2026-12-26T16-42-00-000Z-intent.md`
- Session Notes:
  - `.changes/session-notes/2026-12-24-eval-harness.md`
  - `.changes/session-notes/2026-12-26-unified-permission-mode-and-eval.md`
  - `.changes/session-notes/2026-12-26-context-management.md`
  - `.changes/session-notes/2026-12-26-three-tier-permission-and-context-fixes.md`
  - `.changes/session-notes/2026-12-27-file-tools-concurrency-streaming.md`
  - `.changes/session-notes/2026-12-27-state-store-and-recovery.md`
- Checkpoint: `.changes/qa/checkpoints/chk-001-web-评测中心菜单与双版本可视化对比.md`
