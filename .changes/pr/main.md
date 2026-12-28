## Why

真实运行轨迹 #7f9e9f12 暴露两条连锁缺陷：1) loop.ts 的 toolTimeoutMs(90s) 包裹整个 ports.tools.execute()，将人类点击权限审批的等待时间误算进工具执行超时并返回裸 tool_timeout(status=unknown)，误导模型认为大文件写入超时而被迫拆分 25 步小块写入；2) write_file(append=true) 在模型参数无首尾换行时纯字节拼接且无边界预览，导致 5 个测试文件在分块边界粘连并产生 67 个语法错误。

## What Changed

1) 内核（src/kernel/limits.ts、loop-types.ts、loop.ts、index.ts）：新增 pausableDeadline 与向后兼容的可选 ToolExecuteOptions.runWithoutToolTimeout，允许在人工审批等待期间暂停单工具倒计时，同时保持对 run.signal（用户取消/整轮 maxDurationMs）的即时响应；2) 工具注册表（src/plugins/tool-registry/）：向 ToolExecutionContext 透传 runWithoutToolTimeout；3) 权限控制器（src/plugins/permission/）：审批等待经由 runWithoutToolTimeout 执行，新增可选 approvalTimeoutMs 独立超时配置，超时/旧路径审批超时返回 status=not_executed 与明确的 permission_denied[approval_timeout] 提示，告知模型工具未执行且与文件大小/性能无关；4) write_file 工具（src/plugins/tool-write-file/）：append=true 且目标非空文本文件首尾均无换行时通过 O_NOFOLLOW 安全读取并按原文件 LF/CRLF 风格自动补换行（计入 maxWriteBytes），回显拼接处前后各 2 行带行号预览与 autoNewline 标记，并更新工具描述提示常规文件应整文件一次写入；5) 补充 3 组端到端与单元测试及 session note。

## Files Changed

```
A	.changes/session-notes/2026-12-28-approval-timeout-and-write-append.md
M	src/kernel/index.ts
M	src/kernel/limits.ts
M	src/kernel/loop-types.ts
M	src/kernel/loop.test.ts
M	src/kernel/loop.ts
M	src/plugins/permission/controller.ts
M	src/plugins/permission/permission.test.ts
M	src/plugins/permission/types.ts
M	src/plugins/tool-registry/registry.ts
M	src/plugins/tool-registry/types.ts
M	src/plugins/tool-write-file/tool-write-file.test.ts
M	src/plugins/tool-write-file/write-file.ts
```

## Related Issues

- TODO

## Multi-Issue Reason

N/A

## Behavior To Preserve

TODO

## Validation

npm run typecheck 通过；npm test 26 文件 147/147 通过（含 loop/permission/tool-write-file 新增回归测试）；npm run build 通过；node tools/loctek/match-checks.mjs 与 git diff --cached --check 通过。

## Risks

涉及内核超时控制（src/kernel/limits.ts、loop.ts）与权限审批路径（src/plugins/permission/controller.ts）：必须保留 run.signal 用户取消与整轮 maxDurationMs 底线（暂停期间不得悬挂）、审批超时/拒绝必须 Fail-Closed 返回 not_executed 且绝不调用 next()；write_file(append=true) 定位于代码/文本按行分块追加，若需纯字节无换行拼接应使用 edit_file 或整文件写入；所有新增字段均可选，回滚本提交即可恢复原行为。

## Rollback Plan

TODO

## Loctek Records

- Intent: .changes/intents/main/2026-12-28T02-50-31-048Z-intent.md
