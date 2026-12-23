# 架构边界与最小只读实现

> 已按 [ADR-003](../.changes/adr/ADR-003-ts-cordis-trajectory-and-hitl-gate.md) 实现 TypeScript + Cordis 最小只读 Loop、当前模型适配与脱敏 JSONL。下文的 StateStore、通用 Hooks、Evaluator、压缩及 Fork/Diff 仍属目标架构，不能视为已实现；实际入口与边界见 [实现笔记](notes/04-minimal-loop.md)。

## 1. 最小闭环

```text
用户输入 → 构建上下文 → 调用模型（记录 Request 真实快照）
                            ↓
                 最终回答 / 请求工具调用
                            ↓
                      检查权限与参数
                            ↓
                        执行工具
                            ↓
             记录过程事件（Record）并回到模型调用
```

循环在最终回答、用户取消、达到步数/预算限制或不可恢复错误时结束，并显式记录结束原因（`StopReason`）。

首版按 [ADR-004](../.changes/adr/ADR-004-minimal-loop-and-native-thinking.md) 实现原生思考 + 简单结束，不增加显式规划、阶段路由或 ABC 周期检测。默认 `recipes/read-only` 装配 `context-basic`、`model-openai-chat`、`tool-registry`（挂载独立插件 `tool-read-file`）与 `trace-jsonl` 四个槽位服务，并由外层 `src/web` 与全局 `harnevo` CLI 提供本地聊天与轨迹工作台；Slice 0 探针留作显式注入的生命周期测试基线。

## 2. 三层解耦模型（面向可拆分、可重组与自进化）

```text
┌─────────────────────────────────────────────────────────────┐
│  3. 声明式装配层（Recipe / Profile）                         │
│     定义一套 Harness 启用的插件组合、槽位实现、顺序与阈值     │
└──────────────────────────┬──────────────────────────────────┘
                           ▼ Cordis 插件挂载与依赖解析
┌─────────────────────────────────────────────────────────────┐
│  2. 可替换槽位 & 钩子层（Cordis Services / Plugins）         │
│     ModelAdapter │ ContextPolicy │ ToolRuntime │ LoopHooks  │
│     StateStore   │ TraceObserver │ Evaluator（自进化预留）   │
└──────────────────────────┬──────────────────────────────────┘
                           ▼ 实现统一契约 & 契约测试
┌─────────────────────────────────────────────────────────────┐
│  1. 极薄不变内核（Invariant Kernel，不可拔插）               │
│     领域 IR（Message / ToolCall / ToolResult / Event /      │
│     StopReason / Budget）+ 线性主循环 + 物理熔断底线         │
└─────────────────────────────────────────────────────────────┘
```

### 顶层 Cordis `Context` 核心槽位白名单

为避免全局 `Context` 类型膨胀，仅以下核心槽位作为顶层 `Service` 挂载到 `ctx`。代码组织采用**单包内按模块目录物理拆分**（例如 `src/kernel/`、`src/plugins/<name>/`、`src/recipes/`），每个模块独立目录、仅通过唯一 `index.ts` 暴露公开出口，禁止跨模块深层引用内部实现，并配套模块头职责说明、公开契约中文 JSDoc 与关键“Why”注释（后期可平滑升级为多包 Monorepo）：

| 槽位 / 组件 | 职责 | 变化频率与可插拔性 |
| --- | --- | --- |
| **Kernel / Runner** | 驱动线性执行循环，强制执行步数/耗时/Token 熔断、取消传播与工具配对校验 | **极低（内核不可拔插）** |
| **`ctx.model`** (`ModelAdapter`) | 转换供应商协议、流事件与工具调用格式，隔离具体模型 SDK | 中（按供应商/协议替换） |
| **`ctx.context`** (`ContextPolicy`) | 组织系统指令、会话消息、裁剪/压缩、记忆与提醒注入 | **极高（核心实验轴）** |
| **`ctx.tools`** (`ToolRuntime`) | 工具注册（`this.caller.effect` 可撤销绑定）、参数校验、权限拦截与输出卸载 | 高（按任务/实验增删工具集） |
| **`ctx.trace`** (`TrajectoryObserver`) | 录制 Append-only 三层轨迹、执行脱敏过滤并提供回放导出 | 低（核心契约，支持多订阅者） |
| **`ctx.store`** (`StateStore`) | 会话消息、断点状态与未完成副作用记录的持久化及恢复 | 中（内存 / 文件 / 数据库替换） |
| **LoopHooks** | 挂载在有限生命周期点（`beforeModel` / `afterModel` / `beforeTool` / `afterTool` / `onError` / `onDoomLoop`）的横切策略 | **极高（规划/反思/自愈/审批等）** |
| **Interface / Evaluator** | 交互入口（CLI / Web）与外置任务集评估器（支持对比不同 Recipe 指标） | 按阶段独立扩展 |

### Cordis 使用的三条硬护栏

1. **内核底线不可卸载**：物理熔断、取消信号与 `ToolCall`/`ToolResult` 配对不变量由 Kernel 强制兜底，不交由普通可卸载插件保证。
2. **主循环保持线性可读**：`Runner` 显式调用核心槽位方法，不把主执行链路打散成相互隐式触发的事件总线；`ctx.on` 等钩子仅用于受控的横切扩展。
3. **作用域与可撤销纪律**：禁止向子插件透传根 `rootCtx`；所有工具、钩子、子进程、定时器均通过插件自有 `ctx` 或服务侧 `this.caller.effect()` 注册，确保插件 `dispose()` 时零残留回收。

## 3. 轨迹可观测契约（Model-Visible = Recorded）

为同时支持**人工白盒把控细节**与**实验/自进化归因**，所有运行从阶段 1 起遵循“模型可见 = 已记录”：

- **追加只写（Append-only JSONL）三层账本**：
  - **Round（轮次）**：一次用户输入到终止的完整运行；
  - **Request（模型请求快照）**：每一次真正发往模型的**完整入模上下文**（System Prompt、Messages、Tools Schema、模型参数）与原始模型响应（Reasoning/Text/ToolCalls/Usage）；
  - **Record（细粒度事件）**：工具入参、耗时、原始输出与裁剪/卸载后回传模型的输出、Hook 改写记录、压缩事件及 `StopReason`。
- **脱敏边界**：落盘前通过统一脱敏过滤器屏蔽 API Key、Token 等敏感凭证（遵循 [AGENTS.md](../AGENTS.md) §6）。
- **本地可视化页面**：初期先以 JSONL 落盘至 `runs/<timestamp>-<roundId>.jsonl`，随后配套独立的可视化轨迹查看页面，用于逐轮核对“模型实际看到了什么”，并为后续 **Fork（断点分叉）**、**Diff（双轨迹对比）** 与 **Trajectory-as-Judge** 打基础。

## 4. 契约测试与自进化实验边界

- **契约测试（Contract Tests）**：每个核心槽位配套实现无关的协议级测试（例如任何 `ContextPolicy` 不得破坏工具请求与结果配对；任何 `ToolRuntime` 必须遵守取消与超时契约）。新策略模块通过契约测试后即可安全装入 Recipe。
- **实验与自进化分层**（实验记录按 [实验记录模板](../experiments/README.md) 维护）：
  - **L1 组合/参数演进**：保持模块代码不变，仅通过不同 Recipe 切换插件组合、顺序与阈值并在固定任务集上对比；
  - **L2 策略插件演进**：针对单个槽位或 Hook 新增独立插件（零修改内核与默认基线），通过契约测试后挂载进实验 Recipe 对照评测；
  - **L3 结构演进**：仅当现有槽位或 IR 无法表达新思路时，由人工评审通过 ADR 演进内核契约。

## 5. 阶段 1 实现前需逐项敲定的问题

- 首个端到端场景、Node/TS 工具链（包管理器、测试框架）与首个模型协议适配范围；
- 核心领域 IR 与 `Round / Request / Record` JSONL Schema v1 的最小字段集；
- 取消信号（`AbortSignal`）如何穿透模型流式请求、正在执行的工具及 Cordis 插件 `dispose()`；
- 哪些错误可重试、如何避免重复执行有副作用的工具，以及会话恢复时如何处理未完成工具调用。
