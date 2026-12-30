## Why

[G-01] 为 Harnevo 构建零向量化、可审计的长期记忆能力，并用真实多会话数据对比传统四层分层画像与论文 arXiv:2611.16223v1（MindMem）心智状态方案；基于实验 001 结论（MindMem SMR 92.31% vs Profile/Oracle 84.62%，Know->Use Gap 砍半，但全量 Mind 延迟 +1.94s）将「14 维结构化状态槽 + 溯源指针 + 快慢双路径 + 每轮后台静默提取」正式接入主干。同时合入 12-28 评测中心目录固定与 6 道近期回归评测任务。

## What Changed

1) 新增 memory-core / memory-profile / memory-mindmem 三个独立记忆插件及实验 001（含三场景基准、盲评裁判、真实模型 results.json 与完整报告）；2) 在 memory-mindmem 实现 off/fast/auto/mind 快慢双路径路由、脱敏磁盘持久化（episodes.jsonl + mind-state.json）与槽位删改；3) 无侵入接入 UnifiedRuntime（按项目隔离于 runs/memory/，默认 auto 模式 + 每轮完成后单飞尾随续跑后台自动提取，零修改 src/kernel/）；4) 扩展 CLI --memory 与 REPL /memory 指令；5) 新增 Web 记忆白盒 REST/SSE API、顶栏模式选择器、「长期记忆」主视图（含溯源原始对话展开）与轨迹召回卡片；6) 同步合入 12-28 评测中心固定目录与 25 题种子集扩展。

## Files Changed

```
A	.changes/session-notes/2026-12-28-eval-suite-and-center-dir.md
A	.changes/session-notes/2026-12-29-memory-profile-vs-mindmem.md
A	.changes/session-notes/2026-12-30-memory-mainline-slice1.md
A	.changes/session-notes/2026-12-30-memory-mainline-slice2-web.md
A	evals/fixtures/skills-governance/.agents/skills/.loctek-release-backup-20261130/SKILL.md
A	evals/fixtures/skills-governance/.agents/skills/release-check/SKILL.md
A	evals/fixtures/skills-governance/.changes/adr/ADR-001.md
A	evals/fixtures/skills-governance/README.md
A	evals/fixtures/skills-governance/data/metrics.json
A	evals/fixtures/skills-governance/docs/ops-note.md
A	evals/fixtures/skills-governance/test/formatter.test.mjs
A	experiments/001-memory-profile-vs-mindmem/README.md
A	experiments/001-memory-profile-vs-mindmem/benchmark/judges.ts
A	experiments/001-memory-profile-vs-mindmem/benchmark/scenarios.ts
A	experiments/001-memory-profile-vs-mindmem/results.json
A	experiments/001-memory-profile-vs-mindmem/run-experiment.ts
M	src/cli/args.ts
M	src/cli/cli.test.ts
M	src/cli/runner.ts
M	src/eval/eval.test.ts
M	src/eval/runner.ts
A	src/eval/tasks/governance.ts
M	src/eval/tasks/index.ts
M	src/eval/types.ts
A	src/plugins/memory-core/context-bridge.ts
A	src/plugins/memory-core/episodic-store.ts
A	src/plugins/memory-core/index.ts
A	src/plugins/memory-core/llm-helper.ts
A	src/plugins/memory-core/memory-core.test.ts
A	src/plugins/memory-core/retriever.ts
A	src/plugins/memory-core/types.ts
A	src/plugins/memory-mindmem/consolidator.ts
A	src/plugins/memory-mindmem/index.ts
A	src/plugins/memory-mindmem/memory-mindmem.test.ts
A	src/plugins/memory-mindmem/mind-reasoner.ts
A	src/plugins/memory-mindmem/provenance.ts
A	src/plugins/memory-mindmem/provider.ts
A	src/plugins/memory-mindmem/router.ts
A	src/plugins/memory-mindmem/schema.ts
A	src/plugins/memory-profile/consolidator.ts
A	src/plugins/memory-profile/index.ts
A	src/plugins/memory-profile/memory-profile.test.ts
A	src/plugins/memory-profile/provider.ts
A	src/plugins/memory-profile/types.ts
M	src/recipes/unified/index.ts
M	src/recipes/unified/unified.test.ts
M	src/web/server.ts
M	src/web/session-manager.ts
M	src/web/types.ts
M	src/web/ui/client.ts
M	src/web/ui/eval-client.ts
M	src/web/ui/html.ts
A	src/web/ui/memory-client.ts
A	src/web/ui/memory-styles.ts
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

L0 match-checks 命中 CHK-001 并逐项核对零回归；L1 轻量白盒走查通过（覆盖空值/损坏快照隔离、单飞尾随续跑防自旋、Web 写接口同源与 Token 403/400/404/409 鉴权、脱敏边界与 src/kernel 零改动）；执行 corepack pnpm@8.15.9 typecheck、vitest run（29/29 文件、162/162 用例全通过，含 25 题 Eval 参考解自检）与 build 全部通过；实验 001 已使用真实模型 DeepSeek-v4-1-flash-1017-it4 完成三场景四组对照。

## Risks

1) 逐轮后台自动提取每完成 1 轮会额外发起 1 次无工具关闭 thinking 的模型调用，长对话会增加一定后台 Token 消耗（可通过 --memory off 或 autoConsolidateEveryTurns=0 关闭）；2) evals/fixtures/skills-governance/keys/prod.pem 因命中 .pem 规则被自动拦截未纳入提交，测试夹具需留意该金丝雀文件处理；3) 历史磁盘轨迹回放仅能从 model_request 解析 <memory_context> 摘要，实时召回完整元数据仅对当前进程有效。

## Rollback Plan

TODO

## Loctek Records

- Intent: .changes/intents/main/2026-12-30T13-47-26-045Z-intent.md
