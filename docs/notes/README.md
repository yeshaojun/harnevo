# Harnevo 知识库与持续沉淀机制

> 本目录是 Harnevo 的**活文档知识层**：承接初始理论笔记，并在后续每一次架构设计、编码实现、排障和实验中，自动沉淀可复用的工程经验，同时作为 [工程化 HTML 演讲稿](../../slides/README.md) 的唯一内容来源。

## 一、目录分工

| 路径 | 用途 | 维护方式 |
| --- | --- | --- |
| `docs/notes/00-harness-foundations.md` | Harness 架构基准笔记（12 个核心主题总纲） | 随项目进展更新每个主题的状态标签、实战验证结论与 Harnevo 落地链接 |
| `docs/notes/01-*.md` ~ `NN-*.md` | 按模块/阶段沉淀的专项实战笔记（随实现逐步新增） | 每完成一个模块、关键踩坑或实验后新增/追加 |
| `docs/notes/archive/` | 导入的外部原始笔记归档（只读备份，保留出处与原貌） | 保持原样不修改，便于回溯原始灵感 |

## 二、笔记状态机（防漂移契约）

每篇笔记和每个核心机制必须标注以下状态之一，严禁把未验证的理论写成已实现事实：

- `[理论参考]`：来自外部笔记、论文或社区案例，尚未在 Harnevo 中实现。
- `[实验中]`：已在分支或实验目录（`experiments/`）搭建对照，尚无最终定论。
- `[已实现]`：已合入 Harnevo 主干代码，具备基础可运行闭环与测试。
- `[已验证]`：经过固定任务集或真实场景验证，有可复现的数据与结论支撑。
- `[已废弃]`：被后续实验证明收益不足或已被更优方案替代（保留踩坑原因，不直接删除）。

## 三、何时自动触发笔记沉淀

结合 [AGENTS.md](../../AGENTS.md) 第 9 条与 [底层原则](../PRINCIPLES.md) 护栏 6，在以下 4 类节点上，AI 协作者在交付代码/实验的同时**自动更新或新增本目录笔记**：

1. **新模块最小闭环跑通**：沉淀“为什么这样设计、核心数据结构、关键取舍、踩过的坑、对应代码路径”，并将总纲对应主题从 `[理论参考]` 升级为 `[已实现]`。
2. **重要排障与反模式发现**：记录触发条件、根因、修复方式及防护机制（优先沉淀为代码级兜底，而非仅加一条提示词）。
3. **架构实验得出结论**：从 `experiments/NNN-*/` 提炼精简结论写入对应笔记，并更新状态为 `[已验证]` 或 `[已废弃]`。
4. **演讲稿同步检查**：每次更新笔记后，检查 [演讲稿同步清单](../../slides/README.md#三演进与同步清单)，决定是否立即更新 HTML PPT 或登记待同步项。

## 四、专项实战笔记模板

后续新增 `docs/notes/NN-<topic>.md` 时采用以下精简结构：

```markdown
# NN · <主题名称>

- 状态：`[实验中]` / `[已实现]` / `[已验证]`
- 关联代码：<相对路径与关键符号>
- 关联实验：<experiments/NNN-... 或 无>
- 关联演讲稿页：<slides/harness-engineering.html #slide-N>

## 1. 要解决的问题
## 2. 理论参考 vs Harnevo 实际落地
## 3. 核心机制与数据流
## 4. 踩坑与反模式
## 5. 验证结果与未决问题
```

## 五、当前知识索引

| 编号 | 文档 | 状态 | 覆盖内容 | 关联演讲稿 |
| --- | --- | --- | --- | --- |
| 00 | [Harness 工程基准笔记](00-harness-foundations.md) | `[理论参考]` | 12 大核心主题：架构范式、Main Loop、慢思考、Provider/Registry、极简工具与容错、并发策略、提示词编译与会话、阶梯压缩与记忆、自愈、防死循环、防御纵深、Subagent 与科学评估 | [harness-engineering.html](../../slides/harness-engineering.html) |
| 01 | [Loop 规划、工程参考与近期研究](01-loop-plan-and-research.md) | `[理论参考]`（简化范围已确认） | 微设计卡 #002、上下文组装、模型协议兼容、结束判断、切片验收与 2026 年研究候选 | Slide 03 / 05 / 08 / 09 / 13 待同步 |
| 02 | [最小 Loop 契约与实现对照](02-loop-contracts.md) | `[已实现]`（Code Gate 已通过） | 原生思考、简单结束、领域类型与端口、契约由红转绿 | Slide 03 / 04 / 05 / 13 待同步 |
| 03 | [自定义网关的原生思考兼容验证](03-model-thinking-gateway-check.md) | `[已验证]`（仅独立 API 冒烟） | 连通性、reasoning_effort 开关差异、推理用量与集成边界 | Slide 04 / 05 待同步 |
| 04 | [最小只读 Loop](04-minimal-loop.md) | `[已验证]`（54 条测试 + 单场景真实闭环） | 线性执行、Cordis 装配、思考续接、只读权限、JSONL 与恢复边界 | Slide 03 / 04 / 05 / 13 待同步 |
| 05 | [本地聊天与轨迹工作台](05-web-workbench-design.md) | `[已实现]`（61 条测试 + 浏览器渲染验收） | Web 优先入口、同会话追问、阶段 Loading、安全脱敏事件、SSE 补发与全局 CLI | Slide 03 / 13 待同步 |
| 06 | [Tool Registry 动态工具注册与路由层](06-tool-registry.md) | `[已实现]`（68 条测试，内核零改动） | 自描述 `ToolSpec`、Cordis 热插拔回收、洋葱中间件、延迟可见性、Fail-Closed 并发评估与独立 `tool-read-file` 插件 | Slide 05 待同步 |
| 07 | [核心工具集（黄金 6 原语与双模式边界）](07-core-tools.md) | `[已实现]`（78 条测试，双模式显式切换） | 共享工作区路径守卫、`read_file` 分页、`glob`/`grep`、`write_file`、4 级容错 `edit_file`、`bash` + 高危拦截中间件与 `recipes/coding` | Slide 05 / 06 / 11 待同步 |
| 08 | [Agent 评测体系理论参考（Anthropic Evals 精读）](08-agent-evals-foundations.md) | `[理论参考]` | 8 大评测构件、`Transcript vs Outcome`、三类 Grader、Capability vs Regression、`pass@k` vs `pass^k`、Step 0–8 路线图与 Harnevo 缺口对照 | Slide 13 待同步 |
| 09 | [自动化评测 Harness 与 Web 评测中心](09-eval-harness.md) | `[已实现]`（88 条测试 + 8 题参考解全过） | `src/eval/` 引擎、`.git` 剥离沙盒、Code-based Grader、`pass@k`/`pass^k`、8 道种子任务、`pnpm eval` 与 Web 评测中心菜单/双版本可视化对比 | Slide 13 待同步 |
| 归档 | [原始导入笔记（2026-07-12）](archive/2026-07-12-harness-raw-note.md) | `[原始归档]` | 来自《得到大脑》的初始完整笔记原文（注：文中外部 OSS 签名图片链接 `Expires=1789033211` 约于 2026-09-10 过期） | — |
