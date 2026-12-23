---
type: intent
branch: main
created_at: 2026-12-23
status: ready
---

# Change Intent · 最小只读 Loop

## 为什么改

用户在审阅简化方案、1A 接口/测试和当前网关验证后，明确要求实现并跑通最小闭环。不能继续把 CLI 探针或独立 API 连通性当成 Agent 已完成工具闭环。

## 改了什么

实现线性 Loop、原生思考与工具状态回传、受限 read_file、脱敏 JSONL 和只读 Cordis Recipe；CLI 默认接当前 .env 模型。保留步数/时间/用量/输出/取消底线，不增加显式规划、路由、周期检测、自动重试或恢复。

## 涉及文件

`src/kernel/`、五个 `src/plugins/` 模块、`src/recipes/read-only/`、CLI，以及 README/AGENTS 现状、CONTRIBUTING、docs/notes/04、架构/路线图/定位、Loctek 与 slides 同步登记。完整范围见 [工作报告](../../work-reports/2026-12-23-minimal-loop.md)。

## 必须保留的行为

kernel 不依赖 Cordis/供应商 SDK；模块仅通过 index 出口；appFiber 幂等清理，REPL/EOF/SIGINT 正确收尾；不重放未知工具结果；真实请求前必须完成轨迹追加。测试显式注入端口/HTTP 替身，不因本机 .env 而付费。

## 验证方式

类型检查、构建和 54 条可控测试通过；真实 2 次模型 + 1 次 read_file，completed，1828 Token。证据见 [验收报告](../../test-reports/2026-12-23-minimal-loop.md)。该 intent 仅准备语义上下文，不代表已提交或推送。

## 风险点

只覆盖当前已验证网关/非流式/单次运行；none 关闭语义不可泛化。JSONL 只查看、不自动恢复，脱敏不保证逐字重放；已知文件边界不是 OS 沙箱，输出预算不保证精确费用上限。回滚方式见工作报告，不能删除用户本地 .env 或误提交密钥/轨迹。
