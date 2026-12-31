## Why

[G-01] 补齐主干评测中心（src/eval/）对长期记忆模块的回归与能力评测覆盖，支持在 Web 评测中心可视化对比 off/fast/auto/mind 模式；同时将长期记忆双路径引擎与 Web 白盒面板的核心契约沉淀为 CHK-002 检查点防退化，并同步工作区演讲稿更新。

## What Changed

1) 新增 .changes/qa/checkpoints/chk-002-长期记忆双路径引擎与-web-白盒记忆面板.md（5 条 [API]/[UI]/[ACTION] 检查项）；2) 扩展 UnifiedMemoryOptions.directory、EvalTask.memoryMode/memorySeed 与 Eval Runner 独立临时记忆目录隔离；3) 为 pnpm eval 新增 --memory off|fast|auto|mind 覆盖参数；4) 新增 Group H 5 道记忆专项种子题（内置种子集 25->30 题）及隔离预置 A/B 单测；5) 同步工作区 slides/README.md 与 slides/harness-whiteboard-deck.html 更新。

## Files Changed

```
A	.changes/qa/checkpoints/chk-002-长期记忆双路径引擎与-web-白盒记忆面板.md
A	.changes/session-notes/2026-12-31-memory-eval-and-checkpoint.md
M	slides/README.md
M	slides/harness-whiteboard-deck.html
M	src/eval/cli.ts
M	src/eval/eval.test.ts
M	src/eval/runner.ts
M	src/eval/tasks/index.ts
A	src/eval/tasks/memory.ts
M	src/eval/types.ts
M	src/recipes/unified/index.ts
```

## Related Issues

- TODO

## Multi-Issue Reason

N/A

## Behavior To Preserve

TODO

## Validation

L0 match-checks 命中 CHK-001 与 CHK-002 全部核对通过；record-checkpoint --check 通过（2 个检查点）；typecheck、vitest run（29/29 文件、163/163 用例含 30 题参考解自检）、pnpm eval --tag memory --verify-refs（5/5 100%）与 build 全绿；真实模型 A/B 对照落盘 runs/evals/：memory-off-baseline (pass@1 20.0%, avg 63.3%, 31340 tok) -> memory-auto-mindmem (pass@1 80.0% +60.0%, avg 92.0% +28.7%, 16357 tok -47.8%, 改善 3/退化 0)。

## Risks

1) memory-temporal-supersede-latest-fact 在真实模型 auto 评测中已准确命中 Valkey 8.0 与 P99 > 120ms，但因模型顺手备注了旧方案名称触发 forbid 断言，留作后续提示词/检索细化观察；2) evals/fixtures/skills-governance/.env.example 与 keys/prod.pem 仍按 .env.*/.pem 安全规则拦截未入库。

## Rollback Plan

TODO

## Loctek Records

- Intent: .changes/intents/main/2026-12-31T05-59-38-645Z-intent.md
