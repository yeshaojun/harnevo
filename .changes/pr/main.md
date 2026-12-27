## Why

实测白盒轨迹暴露出生产级 Harness 多项核心缺口：模型瞬态 429/5xx 与上下文溢出无自救、缺少 LoopHooks 与 Doom Loop 防空转、大输出纯头部截断丢尾部堆栈且无按需查阅、全链路缺少 Prompt Cache 命中统计且 L1 逐步滑窗/System Prompt 拼接击穿 KV Cache、无工具收尾可能泄漏 DSML 伪工具标记、治理目录 .changes/ 被拒且未支持 Skills 渐进式披露加载。

## What Changed

1) 新增 model-resilience 分类退避重试与 cachedInputTokens/cacheCreationInputTokens 解析，内核支持 context_length 至多 1 次响应式压缩；2) 内核开放受控 LoopHooks 并新增 doom-loop 三阶梯（Nudge->Block->WrapUp&Stop）守卫；3) 新增 output-offload 头35%+尾65%截断与 runs/artifacts 脱敏落盘及 deferred 工具 read_artifact；4) 贯通内核/CLI(/usage)/Web(顶栏+轨迹)/Eval 全链路 Token 与缓存命中率统计；5) 冻结 System Prompt 改尾插 system-reminder、L1 改 Sticky Batch 迟滞并豁免 read_skill、拦截 DSML 伪标记泄漏并校准优雅收尾前瞻余量；6) 升级 workspace-guard 双层守卫显式放行 .changes/.cursor/.github 等治理文档（硬黑名单零松动），新增 plugins/skills 与 read_skill 工具；7) bash 超限 timeoutMs 自动钳制至 120000，编码默认预算提升至 240k tok / 20 steps。

## Files Changed

```
A	.changes/session-notes/2026-12-27-skills-and-doc-allowlist.md
A	.changes/session-notes/2026-12-27-stability-resilience-layer.md
M	src/cli/cli.test.ts
M	src/cli/runner.ts
M	src/eval/compare.ts
M	src/eval/eval.test.ts
M	src/eval/metrics.ts
M	src/eval/tasks/index.ts
M	src/eval/tasks/resilience.ts
M	src/eval/types.ts
M	src/kernel/index.ts
M	src/kernel/limits.ts
M	src/kernel/loop-types.ts
M	src/kernel/loop.test.ts
M	src/kernel/loop.ts
M	src/plugins/context-managed/compactor.ts
M	src/plugins/context-managed/context-managed.test.ts
M	src/plugins/context-managed/service.ts
A	src/plugins/doom-loop/detector.ts
A	src/plugins/doom-loop/doom-loop.test.ts
A	src/plugins/doom-loop/index.ts
A	src/plugins/doom-loop/types.ts
M	src/plugins/model-openai-chat/index.ts
M	src/plugins/model-openai-chat/model-openai-chat.test.ts
A	src/plugins/model-resilience/index.ts
A	src/plugins/model-resilience/model-resilience.test.ts
A	src/plugins/model-resilience/retry.ts
A	src/plugins/model-resilience/service.ts
A	src/plugins/model-resilience/types.ts
A	src/plugins/output-offload/artifact-store.ts
A	src/plugins/output-offload/index.ts
A	src/plugins/output-offload/middleware.ts
A	src/plugins/output-offload/output-offload.test.ts
A	src/plugins/output-offload/read-artifact-tool.ts
A	src/plugins/output-offload/truncator.ts
A	src/plugins/output-offload/types.ts
A	src/plugins/skills/index.ts
A	src/plugins/skills/loader.ts
A	src/plugins/skills/read-skill-tool.ts
A	src/plugins/skills/skills.test.ts
A	src/plugins/skills/types.ts
M	src/plugins/state-store/recovery.ts
M	src/plugins/tool-bash/bash.ts
M	src/plugins/tool-bash/tool-bash.test.ts
M	src/plugins/tool-registry/workspace-guard.ts
M	src/recipes/unified/index.ts
M	src/recipes/unified/unified.test.ts
M	src/web/session-manager.ts
M	src/web/trace-store.ts
M	src/web/types.ts
M	src/web/ui/client.ts
M	src/web/ui/eval-client.ts
M	src/web/ui/html.ts
```

## Related Issues

- TODO

## Multi-Issue Reason

N/A

## Behavior To Preserve

TODO

## Validation

corepack pnpm@8.15.9 typecheck 通过；corepack pnpm@8.15.9 test 25 文件 136/136 通过；corepack pnpm@8.15.9 build 通过；node tools/loctek/match-checks.mjs(CHK-001 4 项均保留) 与 git diff --check 通过。

## Risks

unified 默认开启模型重试/Doom Loop/Artifact 卸载/Skills 发现与 240k/20 步预算（均可传配置开关回退）；保持极薄内核预算熔断、recipes/read-only、context-basic、.env/.git/.npmrc/runs/密钥硬拦截与 CHK-001 零破坏；本地 .env 若显式配置 HARNEVO_MAX_TOTAL_TOKENS 会覆盖默认预算；runs/artifacts 暂不自动后台 GC。

## Rollback Plan

TODO

## Loctek Records

- Intent: .changes/intents/main/2026-12-27T11-07-27-426Z-intent.md
