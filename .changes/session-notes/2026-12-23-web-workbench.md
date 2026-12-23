# Session Note: Web 聊天与轨迹工作台

## 决策背景

最小只读 Loop 已跑通，但目前需要从源码启动 CLI、等待整段回答，并手工打开 JSONL。用户希望优化使用体验，原话：“使用可以通过全局cli，然后问答框输入问题，回复loading，但是轨迹我希望是网页端可视化的，当然最好的方式是启动网页端，直接通过对话聊天的方式使用”。当前会话用户身份未核实；不由 Git 作者推断归属。

## 用户决策

- 已明确的目标：全局命令入口、友好的问答/loading、网页可视化轨迹；优先通过网页聊天使用；要求网页样式高级、交互优雅，先走通端到端流程以便后续继续演进 Harness。
- 保留既有已确认范围：接入已验证的模型与原生思考；暂不加入显式任务规划、路由和复杂结束策略。
- 2026-12-23 21:33 用户回复“全部推荐”，明确确认 3 项关键旋钮：
  - **1A（全局 CLI 默认入口）**：`harnevo` 直接启动网页工作台，同时保留 `harnevo run "<问题>"` 和 `harnevo chat`（终端 REPL）。
  - **2A（同会话连续追问）**：仅把成功完成（`stopReason === 'completed'`）的问答保存在服务进程内存并显式传入后续上下文；失败/取消保留在 UI 与轨迹但不污染上下文；刷新只重放事件/轨迹，服务重启后旧轨迹只读可查看。
  - **3A（交付节奏）**：一次性走通完整闭环（契约与行为测试 + 实现 + 构建 + 全局链接 CLI + 验证）。

## 实现方式

用户确认 1A / 2A / 3A 后，已完成端到端闭环实现并保持极薄内核与单包物理目录边界：

1. **内核与安全轨迹出口**：
   - `src/kernel/loop-types.ts`、`src/kernel/loop.ts`：向后兼容地为 `LoopOptions` 增加可选 `initialMessages`（由外层会话显式传入已完成对话），并在 `LoopResult` 返回 `roundId`。
   - `src/plugins/trace-jsonl/index.ts`：先执行统一脱敏再落盘，落盘成功后才把同一份已脱敏记录的克隆传给 `onRecord`，消除原始 `copy` 直通外层的泄露隐患。
   - `src/recipes/read-only/index.ts`：透出 `ReadonlyRuntime.runWithHistory`、`onRedactedRecord` 与工作区/预算/思考元信息。
2. **本地 Web 聊天与轨迹工作台（`src/web/`，仅经 `index.ts` 暴露）**：
   - `src/web/trace-store.ts`：只读扫描 `runs/*.jsonl`，对未结束或截断 JSONL 标为 `incomplete: true` 不崩溃。
   - `src/web/session-manager.ts`：进程内会话管理、单任务并发锁、仅成功完成轮次进入后续上下文、失败/取消不污染上下文、SSE 有序事件缓冲与 `Last-Event-ID` 断线补发（不重跑）。
   - `src/web/server.ts`：Node 原生 `node:http` + SSE，强制仅绑定回环地址（默认 `127.0.0.1`），写接口校验同源 `Origin` 与本次启动生成的 `X-Harnevo-Token`。
   - `src/web/ui/`：Observatory Atelier 精密仪器风双主题 UI（深邃炭墨默认 + 暖纸浅色切换）、实时四阶段 Loading 轨道与计时/停止、安全 Markdown 渲染器（禁原始 HTML 与危险协议）、Round → Request → Record 可视化时间线与脱敏 JSON 检视。
3. **全局 CLI 入口（`src/cli/` + `package.json`）**：
   - `harnevo` 默认启动本地网页工作台（支持 `--port` / `-p` / `--no-open`），保留 `harnevo chat`（终端 REPL）与 `harnevo run "<prompt>"`。
   - `src/cli/index.ts` 增加 `#!/usr/bin/env node` 并使用 `realpathSync` 规范化入口判定，支持通过全局符号链接从任意工作目录启动并正确读取该目录 `.env` 与 `runs/`。
   - `package.json` 配置 `bin.harnevo -> dist/cli/index.js`，构建脚本自动设置 `0755` 权限，已链接到 `/opt/homebrew/bin/harnevo`。

## 已知限制

- 进程内会话不落盘持久化，服务重启后需新开对话，历史 `runs/*.jsonl` 仍可只读浏览。
- 真实模型响应仍为非 Token 逐字流式，前端以实时执行阶段与计时呈现进度。
- 原生思考正文保持脱敏，前端仅展示思考开关状态与供应商实际返回的用量，不伪造推理过程。
- 本轮全部自动验证使用隔离 HTTP 替身，未额外消耗真实付费模型额度；真实模型在网页端的首轮与追问交互待用户直接在已启动的工作台体验验证。

## 影响面

`src/kernel/loop-types.ts`、`src/kernel/loop.ts`、`src/plugins/trace-jsonl/index.ts`、`src/recipes/read-only/index.ts`、`src/web/*`（新增）、`src/cli/*`、`package.json`、`README.md`、`docs/notes/05-web-workbench-design.md`。

## 回滚计划

删除 `/opt/homebrew/bin/harnevo` 软链并按 git diff 回退 `src/web/`、`src/cli/`、`package.json` 及 `kernel`/`trace-jsonl`/`read-only` 的增量改动即可恢复纯终端 CLI 基线；不影响已有 `.env` 与 `runs/*.jsonl`。

## 本轮验证与交付边界

- `corepack pnpm@8.15.9 typecheck` 通过（零报错）。
- `corepack pnpm@8.15.9 test` 全部通过（6 个测试文件，61 条用例，含前端 `vm.Script` 语法校验、Markdown XSS 防护、全链路 HTTP/SSE/脱敏/多轮上下文/并发锁/停止取消/不完整 JSONL 容错与 CLI 入口行为测试）。
- `corepack pnpm@8.15.9 build` 通过，`dist/cli/index.js` 自动具备 `0755` 权限；已链接至 `/opt/homebrew/bin/harnevo` 并在 `/tmp` 目录验证 `harnevo --help` 可直接运行。
- 本轮已通过 `harnevo --port 18739 --no-open` 启动本地工作台并通过内置浏览器进行页面渲染与交互验收。
