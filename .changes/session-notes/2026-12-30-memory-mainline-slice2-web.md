# Session Note: 融合记忆模块主干接入（Slice 2：Web 工作台记忆面板、顶栏切换与轨迹白盒召回卡片）

## 决策背景

Slice 1 已完成 `memory-mindmem` 快慢双路径持久化引擎、`UnifiedRuntime` 集成与 CLI/REPL 支持。用户在验证 `harnevo chat` 后指示直接推进 Slice 2，将长期记忆治理与白盒可观测性接入 Harnevo 本地 Web 工作台。

## 用户决策

1. 用户明确确认直接执行原微设计卡的 Slice 2：在 Web 工作台提供顶栏记忆模式切换、白盒长期记忆面板（按家族浏览 14 维状态槽、查看溯源原始对话、手动巩固、单条删除、清空）与轨迹面板的本轮召回白盒卡片，同时严守现有 `CHK-001`（评测中心菜单与双版本对比）检查点零回归。
2. 用户进一步反馈“记忆应该自动提取，不应依赖手动按钮”，并确认将默认后台自动巩固策略调整为**每完成 1 轮对话立刻后台静默提取**（回答先返回不阻塞，支持单飞尾随续跑消化并发期间新产生的轮次；手动按钮仅作为异常重试兜底）。

## 实现方式

- **后端 DTO 与 REST/SSE API**：
  - `src/web/types.ts`：新增 `MemoryRecallSummary`、`WebMemoryPayload`，扩展 `WorkbenchStateSnapshot`（`memorySlotCount`、`memoryPendingCount`、`lastMemoryRecall`）与 SSE 事件（`memory_changed`、`memory_recall`）。
  - `src/web/session-manager.ts`：通过 `UnifiedRuntime` 记忆钩子捕获实时召回与巩固事件并广播 SSE；提供 `getMemoryState`、`getMemoryEpisodes`、`setMemoryMode`、`consolidateMemory`、`deleteMemorySlot`、`clearMemory`；项目切换时清空上一项目记忆缓存并自动加载新项目 `<runsDirectory>/memory/`。
  - `src/web/server.ts`：暴露 `GET /api/memory`、`GET /api/memory/episodes`、`POST /api/memory/mode`、`POST /api/memory/consolidate`、`DELETE /api/memory/slots/:id`、`POST /api/memory/clear`；全部写接口均受现有同源 + `X-Harnevo-Token` 鉴权保护。
- **前端模块化 UI（零框架，Observatory Atelier 深/浅双主题）**：
  - `src/web/ui/memory-styles.ts` & `src/web/ui/memory-client.ts`：独立模块实现顶栏 `#memory-select` 模式选择器、主导航「长期记忆」视图（KPI 概览 + 家族/状态筛选 + 关键词搜索 + 状态槽卡片 + 点击按需加载溯源原始对话 + 手动整理/单条删除/清空）以及右侧轨迹检视器内的 `.inspector-memory-card`（实时显示快/慢路径、命中槽位、溯源补回与 Mind 指导，历史磁盘轨迹亦自动解析 `<memory_context>` 展示）。
  - `src/web/ui/html.ts`、`styles.ts`、`client.ts`、`eval-client.ts`：接入新视图与事件委托，完整保留「对话与轨迹」「评测中心」与 `CHK-001` 全部既有行为。

## 替代方案（已排除）

- **把记忆面板硬塞进左侧会话侧栏**：14 维状态槽带情境作用域 `scope`、状态标签与多条溯源原文，窄侧栏会严重拥挤难以审计；采用与「评测中心」一致的主视图模式（保留右侧轨迹面板）体验更清晰、层次一致。

## 已知限制

- 历史磁盘轨迹 JSONL 本身只保存实际入模的 `model_request` 文本快照，因此回放旧进程的历史轨迹时，轨迹召回卡片展示的是从 `<memory_context>` 解析出的路径与摘要预览；当前进程刚运行的轨迹则展示完整的实时 `MemoryRecallSummary`（含精确耗时与溯源补回 ID）。

## 影响面

- 新增：`src/web/ui/memory-styles.ts`、`src/web/ui/memory-client.ts`。
- 修改：`src/web/types.ts`、`src/web/session-manager.ts`、`src/web/server.ts`、`src/web/ui/html.ts`、`src/web/ui/styles.ts`、`src/web/ui/client.ts`、`src/web/ui/eval-client.ts`、`src/web/web.test.ts`。
- 不修改：`src/kernel/`、`src/eval/`。

## 回滚计划

移除 `src/web/ui/memory-*` 与 `server.ts`/`session-manager.ts`/`html.ts`/`client.ts` 中的记忆路由和 UI 入口即可回退至 Slice 1 状态。
