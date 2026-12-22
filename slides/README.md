# Harnevo 工程化演讲稿（HTML PPT）

> 本目录存放基于 [知识库笔记](../docs/notes/README.md) 衍生的交互式 HTML PPT 演讲稿。所有动画均为**原理级工程模拟**，而非纯装饰动效，且单文件零外部 CDN 强依赖，离线双击即可流畅演示。

## 一、当前演讲稿

- [harness-engineering.html](harness-engineering.html)：《Harness 驾驭工程：从零构建动态 Agent 运行时》（14 页，覆盖 [00-harness-foundations.md](../docs/notes/00-harness-foundations.md) 全部 12 大主题 + Harnevo 路线与防失控原则）。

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
