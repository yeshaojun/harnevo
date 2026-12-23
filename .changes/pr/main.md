## Why

最小只读 Loop 此前仅支持从源码启动终端 CLI 并手工查看 JSONL；用户明确确认按 1A/2A/3A 方案落地全局 `harnevo` 命令、本地网页聊天与实时阶段 loading 及白盒轨迹可视化，先走通端到端闭环以便后续演进 Harness。

## What Changed

- **内核与安全轨迹出口**：`LoopOptions` 新增可选 `initialMessages`，`LoopResult` 新增 `roundId`；`JsonlTrace.onRecord` 修复为先脱敏落盘后再派发同一份脱敏记录克隆；只读 Recipe 透出 `runWithHistory` 与 `onRedactedRecord`。
- **本地 Web 工作台（`src/web/`）**：基于 Node 原生 `node:http` + SSE（零外部 Web 框架），支持回环绑定限制、同源 + `X-Harnevo-Token` 写鉴权、单任务并发锁、同会话成功问答上下文、SSE `Last-Event-ID` 补发、只读 `runs/*.jsonl` 浏览（容忍截断/未结束日志）及 Observatory Atelier 双主题高级前端和安全 Markdown 渲染器。
- **全局 CLI 与文档**：`harnevo` 默认启动本地网页工作台（支持 `--port`/`-p`/`--no-open`），保留 `harnevo chat`/`repl` 与 `harnevo run "<prompt>"`；`package.json` 增加 `bin.harnevo` 与构建后可执行权限，`src/cli/index.ts` 使用 `realpathSync` 兼容全局软链；同步更新 README、设计笔记与会话记录。

## Files Changed

```text
M	.changes/session-notes/2026-12-23-web-workbench.md
M	README.md
M	docs/notes/05-web-workbench-design.md
M	docs/project/PROGRESS.md
M	package.json
M	src/cli/args.ts
M	src/cli/cli.test.ts
M	src/cli/index.ts
M	src/cli/runner.ts
M	src/kernel/loop-types.ts
M	src/kernel/loop.ts
M	src/plugins/trace-jsonl/index.ts
M	src/recipes/read-only/index.ts
A	src/web/index.ts
A	src/web/server.ts
A	src/web/session-manager.ts
A	src/web/trace-store.ts
A	src/web/types.ts
A	src/web/ui/client.ts
A	src/web/ui/html.ts
A	src/web/ui/markdown.ts
A	src/web/ui/styles.ts
A	src/web/web.test.ts
```

## Related Issues

无独立 Issue，关联阶段目标 `G-01` 直接提交。

## Multi-Issue Reason

N/A

## Behavior To Preserve

- `kernel` 保持极薄且不依赖 Web、Cordis 或模型 SDK；跨模块仅经 `index.ts` 访问。
- `JsonlTrace.onRecord` 必须在落盘成功后派发与磁盘一致的已脱敏记录，绝不透出密钥、私有地址/模型标识或原始推理正文。
- 本地 Web 服务强制绑定回环地址，写接口校验同源与 `X-Harnevo-Token`，单任务并发锁生效，SSE 断线补发绝不重跑模型或工具。
- 同会话追问仅将 `completed` 问答加入后续上下文，失败/取消不污染上下文，超限明确报错不静默裁剪。
- Markdown 渲染转义原始 HTML 并拦截危险协议；保留 `harnevo run` 与 `harnevo chat`/`repl` 及原有 54 条测试。

## Validation

- `corepack pnpm@8.15.9 typecheck`、`test`（6 文件 61 条用例全绿）、`build` 全部通过。
- 验证全局软链 `/opt/homebrew/bin/harnevo` 在 `/tmp` 执行 `harnevo --help` 正常。
- 浏览器实地验收 `http://127.0.0.1:18739`（`1440×900` 与 `700×900` 零控制台/网络错误，轨迹时间线、JSON 切换、深浅色切换与新建会话正常；未发真实模型请求以避免额外费用）。
- 敏感凭证扫描 0 命中；Loctek 权限、L0 路径匹配、intent 校验、进度文档同步与 `git diff --cached --check` 全部通过。

## Risks

- `package.json` 新增全局 `bin` 并调整无参数默认行为为启动网页（原终端 REPL 移至 `harnevo chat`/`repl`）。
- 进程内会话重启不持久化；真实模型仍为非 Token 流式；网页端真实模型问答待用户本地实测。

## Rollback Plan

1. 移除本机全局软链 `rm -f /opt/homebrew/bin/harnevo`。
2. `git revert <commit>` 回退本提交新增的 `src/web/`、`src/cli/`、`package.json` 及 `kernel`/`trace-jsonl`/`read-only` 增量改动，恢复纯终端 CLI 默认入口；操作不影响本地 `.env` 与 `runs/*.jsonl`。

## Loctek Records

- Intent: `.changes/intents/main/2026-12-23T13-48-44-677Z-intent.md`
- Session Note: `.changes/session-notes/2026-12-23-web-workbench.md`
- Design Note: `docs/notes/05-web-workbench-design.md`
