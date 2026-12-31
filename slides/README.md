# Harnevo 工程化演讲稿（HTML PPT）

> 本目录存放基于 [知识库笔记](../docs/notes/README.md) 衍生的交互式 HTML PPT 演讲稿。所有动画均为**原理级工程模拟**，而非纯装饰动效，且单文件零外部 CDN 强依赖，离线双击即可流畅演示。

## 一、当前演讲稿

- [harness-engineering.html](harness-engineering.html)：《Harness 驾驭工程：从零构建动态 Agent 运行时》（14 页，覆盖 [00-harness-foundations.md](../docs/notes/00-harness-foundations.md) 全部 12 大主题 + Harnevo 路线与防失控原则）。
- [harness-whiteboard-deck.html](harness-whiteboard-deck.html)：《如何从 0 搭建一个 Harness 架构？》（22 页手绘白板版，面向部门研发与产品分享；按「问题驱动 → 真实踩坑 → 前沿论文」主线，从 P05 起随垂直 Loop 动态演进、逐块贴上 7 块便利贴积木，并在左侧底部以方案 A 手绘放大镜卡实时展开各模块内部结构；含 P05 实时问答动画、P07/P08 互动翻牌提问、P10 水位线模拟器、P15–P18 RSI 评测流水线与 3 大场景案例、P20–P21 Harnevo 介绍与动手倡议，以及 P22 可点击核心论文参考资料墙）。

## 二、演示快捷键与交互功能

| 按键 / 控件 | 功能 |
| --- | --- |
| `→` / `Space` / `PageDown` | 下一页 |
| `←` / `PageUp` | 上一页 |
| `R` | 重播当前页核心工程动画 |
| `N` | 打开 / 关闭演讲者提词器（Speaker Notes） |
| `O` | 打开 / 关闭全部幻灯片缩略总览网格 |
| `F` | 切换浏览器全屏演示 |
| 页面内交互按钮 | 支持单步推演 Main Loop、触发大文件 Offload、拖动 Compaction 内存水位、点击 Middleware 人工审批等实时演示 |

## 三、演进与同步清单

遵循 [底层原则 §护栏 5](../docs/PRINCIPLES.md)：演讲稿与笔记同源演进，严禁将未验证概念伪装为已实现能力。

- 每一页右上角均有状态徽章（当前理论页标注 `THEORY · 理论参考`，原则页标注 `GUARDRAIL · 工程原则`）。
- 当 Harnevo 某阶段代码与实验落地后：
  1. 先更新 `docs/notes/` 中对应主题状态与实战代码路径；
  2. 将 `slides/harness-engineering.html` 中对应页徽章升级为 `IMPLEMENTED` 或 `VERIFIED`，并把真实实测数据（延迟、Token、成功率）或真实排障案例注入该页动画或演讲备注。

| 页码 | 对应笔记主题 | 当前徽章 | 下一步同步触发条件 |
| --- | --- | --- | --- |
| Slide 03 | Main Loop 核心循环 | `THEORY` | 阶段 1 最小 Harness 跑通后替换为真实消息流与步数契约 |
| Slide 05 | Provider & Tool Registry | `THEORY` | 阶段 1–2 工具层与输出卸载实现后更新真实阈值与数据 |
| Slide 06 | Edit 4 级容错匹配 | `THEORY` | 阶段 2 `edit` 工具单测通过后升级为 `VERIFIED` |
| Slide 09 | Context Compaction & 记忆 | `THEORY` | 阶段 3–4 压缩实验出基线报告后补充真实成本曲线 |
| Slide 10–11 | 自愈 / 防死循环 / 审批拦截 | `THEORY` | 阶段 2 稳定性与安全中间件落地后补充实测回放 |
| Slide 13 | Trace 树 & Fail-to-Pass | `THEORY` | 阶段 3 固定任务集与评测脚本跑通后替换示例指标 |
| Slide 03 / 05 / 13（待同步） | TS + Cordis 可组合底座 & 三层轨迹账本（[ADR-003](../.changes/adr/ADR-003-ts-cordis-trajectory-and-hitl-gate.md)） | `THEORY` | 阶段 1 最小闭环与三层 JSONL 轨迹落地后，在演讲稿中补充 Harnevo 实装架构与回放演示 |
| Slide 03 / 05 / 08 / 09 / 13（待同步） | [Loop 规划与研究](../docs/notes/01-loop-plan-and-research.md)：上下文投影、模型协议、终止与验收的区别 | `THEORY` | 简化范围已确认；对应切片实现并验收后更新真实数据流，研究提案不升级为已实现徽章 |
| Slide 03 / 04 / 10（待同步） | [Loop 规划 §8](../docs/notes/01-loop-plan-and-research.md#8-讨论补充复杂任务推理与周期性无进展待确认)：规划阶段与 A→B→C 周期检测候选 | `THEORY` | 当前已后置，未来仅在独立策略验证后演示有界恢复与误报边界；不把旧笔记中的强制思考/提醒效果当作事实 |
| Slide 03 / 04 / 05 / 13（待同步） | [当前简化范围与 Loop 契约](../docs/notes/02-loop-contracts.md) | `THEORY`（HTML 示例待换） | 1B 已通过，原 31 条红灯已转绿；应由 04 笔记更新真实消息流，不把显式规划/ABC 检测标成已实现 |
| Slide 04 / 05（待同步） | [自定义网关思考验证](../docs/notes/03-model-thinking-gateway-check.md) | `THEORY`（HTML 示例待换） | 可补充“HTTP 200 不等于思考开关有效”和 high/none 差异；独立 API 证据与后续 Loop 验收分别引用 |
| Slide 03 / 04 / 05 / 13（当前已具备同步证据） | [最小只读 Loop](../docs/notes/04-minimal-loop.md) | `THEORY`（本轮仅登记，未改 HTML） | 可更新为真实 2 次模型/1 次工具/1828 Token、54 条测试、受限文件与 JSONL；每个机制单独升级，不将全套理论动画整体标为已验证 |
| Slide 05（待同步） | [Tool Registry 动态工具注册与路由层](../docs/notes/06-tool-registry.md) | `THEORY`（本轮仅登记，未改 HTML） | 已落地 `tool-registry` + `tool-read-file`（Cordis 自动回收、洋葱中间件、Fail-Closed 并发判定、延迟可见性）；可在 Slide 05 升级 Tool Registry 部分为 `IMPLEMENTED`（不含 Offload/多工具实装） |
| Slide 05 / 06 / 11（待同步） | [核心工具集（黄金 6 原语与双模式边界）](../docs/notes/07-core-tools.md) | `THEORY`（本轮仅登记，未改 HTML） | 已落地 `read_file` 分页、`glob`、`grep`、`write_file`、4 级容错+唯一性 `edit_file`、`bash` 进程组强杀与基础高危拦截中间件（不含人工审批 UI 与并行调度） |
| Slide 13（待同步） | [Agent 评测体系理论参考（Anthropic Evals 精读）](../docs/notes/08-agent-evals-foundations.md) | `THEORY`（本轮仅登记，未改 HTML） | 补充 `Transcript vs Outcome` 分离、三类 Grader、`Capability → Regression` 毕业机制、`pass@k` vs `pass^k` 及“评产出不卡路径”原则；保持理论徽章，待 Harnevo 评测基线跑通后注入实测数据 |
| Slide 13（已具备实现证据） | [自动化评测 Harness 与 Web 评测中心](../docs/notes/09-eval-harness.md) | `THEORY`（本轮仅登记，未改 HTML） | 已落地 `src/eval/`、`evals/fixtures/`、8 道种子任务参考解自检与 Web 评测中心菜单/双版本对比；可将评测框架部分升级为 `IMPLEMENTED`，真实模型指标待跑通基线后再升级为 `VERIFIED` |
