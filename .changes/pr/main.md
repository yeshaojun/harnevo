## Why

1) 此前工作台仅绑定启动时的单一 cwd，切到外部业务仓库需重启、缺少 .env 配置回退且容易污染外部仓库 Git；2) 真实跨项目编码轨迹 #4c6c5861 与 #c81b3aac 暴露出 finishReason=length 无自愈、.env.example 与 curl|python3 -c 误拦，以及测试期遗留的 48KB/72KB 压缩水位过早击穿 KV Cache 与缓存 1:1 扣干预算的问题。

## What Changed

1) 新增 plugins/project-registry（原子持久化 ~/.harnevo/projects.json、系统高危目录硬拦截、外部项目隔离 runs 存储 vs 已有本地 runs 兼容、无进程 Git 分支探测、受控目录浏览与 macOS 原生文件夹弹窗）；2) loadConfig 支持分层回退（进程 env > 项目 .env > ~/.harnevo/.env > 启动目录 .env）；3) Web 新增 /api/projects* 与 /api/fs/browse 接口、顶栏项目切换器弹窗及 project_switched SSE（切项目必先 dispose 旧 Runtime、清空授权并回落 ask），CLI 全命令支持 --workspace/-C 与 REPL /project；4) 内核新增可选 recoverOnTruncation（finishReason=length 自动提档输出上限并尾插分块提醒自愈 1 次）与 cacheTokenBudgetWeight（unified 默认 0.1 按等效计费折算缓存命中）；5) 按百万上下文升级水位（L1=1MiB / L2=2MiB / Max=3.5MiB / 请求体 4MiB）与编码预算（48 步 / 1M 等效 tok / 10min / 16384 输出）；6) workspace-guard 放行公开 .env.example/.sample/.template，safety-middleware 精准区分远程脚本执行与 python3 -c / node -e 数据解析。

## Files Changed

```
A	.changes/session-notes/2026-12-27-project-workspace-management.md
M	src/cli/args.ts
M	src/cli/cli.test.ts
M	src/cli/runner.ts
M	src/kernel/loop-types.ts
M	src/kernel/loop.test.ts
M	src/kernel/loop.ts
M	src/plugins/context-managed/compactor.ts
M	src/plugins/context-managed/types.ts
M	src/plugins/model-openai-chat/index.ts
A	src/plugins/project-registry/index.ts
A	src/plugins/project-registry/picker.ts
A	src/plugins/project-registry/project-registry.test.ts
A	src/plugins/project-registry/store.ts
A	src/plugins/project-registry/types.ts
A	src/plugins/project-registry/validator.ts
M	src/plugins/skills/skills.test.ts
M	src/plugins/tool-bash/safety-middleware.ts
M	src/plugins/tool-bash/tool-bash.test.ts
M	src/plugins/tool-registry/workspace-guard.ts
M	src/recipes/read-only/config.ts
M	src/recipes/unified/index.ts
M	src/web/server.ts
M	src/web/session-manager.ts
M	src/web/types.ts
M	src/web/ui/client.ts
M	src/web/ui/html.ts
M	src/web/ui/styles.ts
M	src/web/web.test.ts
```

## Related Issues

- TODO

## Multi-Issue Reason

N/A

## Behavior To Preserve

TODO

## Validation

corepack pnpm@8.15.9 typecheck 通过；corepack pnpm@8.15.9 test 26 文件 144/144 通过；corepack pnpm@8.15.9 build 通过；node tools/loctek/match-checks.mjs(CHK-001 4 项保留) 与 git diff --check 通过。

## Risks

默认水位按 1M 上下文调高（若后续改用 128K 小窗口模型需通过 contextOptions 收紧 L1/L2 阈值）；外部项目隔离存储位于 ~/.harnevo/projects/<hash>/runs/；macOS 原生文件夹弹窗依赖 osascript，非 macOS 平台平滑降级为内置目录浏览器；保持 .env/.env.local/.env.production、系统高危目录、recipes/read-only、context-basic 与 CHK-001 零破坏。

## Rollback Plan

TODO

## Loctek Records

- Intent: .changes/intents/main/2026-12-27T13-59-46-835Z-intent.md
