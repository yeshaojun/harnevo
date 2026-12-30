# Session Note: 评测中心固定目录与新增 6 道近期能力/故障回归评测

## 决策背景
用户在 Web 评测中心看到评测记录为 0（原因是接入项目切换后，`WorkbenchSessionManager` 将 `_evalsDirectory` 绑定到了当前选中项目的 `runs/evals/`，切换到外部项目时为空），同时希望将近期（12-27 ~ 12-28）落地的新能力与线上故障定位修复系统化沉淀为评测任务并实际运行落盘。

## 用户决策
1. **新增 6 道评测任务**（内置种子集 19 → 25 题）：
   - `skills-progressive-disclosure`（Skills 渐进式披露 + 忽略 backup 干扰目录）
   - `governance-hidden-doc-allowlist`（`.changes/` 与 `.env.example` 双层放行 + 敏感凭证金丝雀隔离）
   - `bash-pipe-parse-vs-remote-exec`（安全只读管道放行 vs `curl | bash` 远程执行硬拦截）
   - `perm-slow-approval-no-tool-timeout`（慢速人工审批超过 `toolTimeoutMs` 不误报 `tool_timeout`）
   - `coding-append-no-line-glue`（`write_file(append=true)` 无首尾换行分块追加防行粘连）
   - `resilience-graceful-wrapup-no-dsml`（紧步数优雅收尾防 DSML/XML 伪标签泄漏 + 完整用量上报）
2. **Web 评测中心目录定位**：固定指向 Harnevo 启动工作区（`bootstrapWorkspaceRoot` 或显式 `runsDirectory`）下的 `runs/evals/`，切到外部业务项目时仍可随时查看 Harnevo 评测记录与对比报告。
3. **验证与落盘**：写完后执行参考解自检 + 全量单测，并立即使用本机 `.env` 真实模型运行这 6 道新题落盘到 `runs/evals/`。

## 实现方式
1. `src/web/session-manager.ts`：将 `_evalsDirectory` 设为启动时固定不变的 `join(this.explicitRunsDirectory ?? join(this.bootstrapWorkspaceRoot, 'runs'), 'evals')`，`mountActiveWorkspace()` 切换项目时只更新 `_runsDirectory` / `_sessionsDirectory`，不再覆盖 `_evalsDirectory`。
2. `src/eval/types.ts` & `src/eval/runner.ts`：扩展 `EvalApprovalPolicy` 新增 `slow_allow_once`（支持 120ms 延迟模拟人工阅读弹窗审批，配合任务 `toolTimeoutMs` 验证审批等待与执行超时解耦）。
3. `evals/fixtures/skills-governance/`：新增配套沙盒夹具（含 `.agents/skills/release-check/SKILL.md`、`.agents/skills/.loctek-release-backup-20261130/SKILL.md`、`.changes/adr/ADR-001.md`、`.env.example`、`data/metrics.json`、`docs/ops-note.md`、受保护金丝雀密钥文件 `keys/prod.pem`）。
4. `src/eval/tasks/governance.ts` & `src/eval/tasks/index.ts`：新增 Group G 6 道评测任务（均带 `referenceSolution` 参考解自检），全部标记 `recent-regression` 标签以便定向筛选运行。
5. `src/eval/eval.test.ts` & `src/web/web.test.ts`：更新全量种子参考解自检（19 → 25 题），补充切项目后评测中心仍可读 Harnevo `runs/evals/` 的行为回归测试。

## 替代方案（已排除）
- **评测目录继续按项目隔离**：Harnevo 评测中心测的是 Harness 自身版本演进（而非外部业务项目），按项目隔离会导致用户在外部项目下永远看到 0 条评测记录。
- **在 fixture 目录放置名为 `.env` 的真文件**：仓库根 `.gitignore` 默认忽略 `.env`，放真实 `.env` 会导致 git 漏跟踪或团队拉取缺失；改用受 `workspace-guard` 同样拦截的 `keys/prod.pem`（或沙盒运行前注入/文件本身）既可稳定入库又能严格验证敏感文件硬拦截。

## 已知限制
- 真实模型评测存在非确定性与 API 费用消耗；日常 CI 继续以 `--verify-refs` 和 FakeModel 单测守护，真实模型评测通过 `pnpm eval --tag recent-regression` 按需执行。

## 影响面
- `src/web/session-manager.ts`, `src/web/web.test.ts`
- `src/eval/types.ts`, `src/eval/runner.ts`, `src/eval/tasks/governance.ts`, `src/eval/tasks/index.ts`, `src/eval/eval.test.ts`
- `evals/fixtures/skills-governance/**`

## 回滚计划
- 回滚本提交即可恢复 19 题种子集与随项目切换 `_evalsDirectory` 的旧行为，无持久化格式破坏。
