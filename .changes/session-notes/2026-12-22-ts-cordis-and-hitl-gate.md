---
type: session-note
branch: main
issues: []
created_at: 2026-12-22
---

# Session Note: 确立 TypeScript + Cordis 可组合底座、三层轨迹铁律与人机把控闸门

## 决策背景

Harnevo 处于阶段 0（尚未实现运行时代码）。用户在正式进入编码前提出两项核心工程诉求，并结合对 DeepSeek Harness（DSH）的观察明确了技术倾向：

1. 项目需要从 0 搭建 Harness 并支持后续自进化探索，要求模块可拆分、可重新组装；参考 DeepSeek Harness，希望吸收 Cordis 在时间（插件生命周期与可逆副作用）和空间（响应式服务依赖注入）上的可组合机制，以及“模型可见 = 可通过轨迹观测”的清晰轨迹能力。
2. 项目由 AI 编写代码、用户不手写代码，但用户需要自主把控 Harness 内部细节并随时做最新实验，避免 AI 生成速度过快导致细节失控或暗中做出未确认决定。
3. 用户本身为前端出身，对 TypeScript 最熟悉，希望先落实规则与架构文档（第一步），再进入后续阶段 0 选型微设计卡。

## 用户决策

用户原话摘录（本轮会话，按时间顺序）：
- “针对当前项目，我有两个需求，1.这个项目会从0开始搭建harness，以及做一些harness自进化的探索，所以我希望后续模块是可拆分，重新组装得；2.项目会使用AI进行搭建，不会自己手写代码，但是harness里得各个细节我希望能自主把控，可能会找一些最新的实验做探索，但是呢，ai写代码非常快，可能我还没关注，AI就写完了；针对这两个问题，你有什么好的解决方案么？”
- “再讨论一些细节，我之前关注过deepseek harness的方案，他有几个特点，1.一切皆插件，底层通过Cordis来实现，把时间（插件生命周期与副作用）和空间（服务与依赖的注入）都做成了可撤销，可组合的机制。一个插件注册的资源，会在它卸载时被自动、完整地回收；一个服务出现或消失，依赖它的插件会自动联动处理。  2.deepseek的轨迹非常清晰，模型可见的，就可以通过轨迹观测（这一点你也提到了）。deepseek的这种方式有什么可以借鉴的地方吗”
- “我可以使用TS来编写，因为我之前就是前端出身，对TS是最熟悉的；方案可以用B，但是我对Cordis并不熟悉，你能否先帮我理解一下”
- “先走第一步；Cordis的使用我看明白了，this.caller.effect跟react的useEffect也是类似的，只不过我不知道Cordis底层是如何实现的，这个有机会后面再聊”
- “还有一点，我希望代码是按模块的，物理意义上的拆分，而且要有必要的注释，这个是否需要写进记忆文件？”
- “方案B”

| 条目 | 参与者 | 提出者（人/AI） | 决策人 | 确认状态 | 来源与证据 |
| --- | --- | --- | --- | --- | --- |
| 选择 TypeScript + Cordis（方案 B）作为技术栈与可组合底座 | 当前会话用户、当前助手 | 用户提出前端 TS 背景与 DeepSeek Harness/Cordis 参考，助手归纳为方案 B | 当前会话用户（真实身份未知） | 已确认 | 本节所引用户原话（当前会话，无独立消息 ID，不读取私有会话库） |
| 落地“第一步”：将人机把控闸门补进 `AGENTS.md`，并将 TS + Cordis + 三层轨迹账本沉淀为 ADR 与架构蓝图 | 当前会话用户、当前助手 | 助手提出两步推进建议，用户明确选择先走第一步 | 当前会话用户（真实身份未知） | 已确认 | 本节所引用户原话（“先走第一步”） |
| 将“单包内按模块目录物理拆分（方案 B：独立目录 + 唯一 `index.ts` 出口）+ 必要注释”写入长期记忆文件 `AGENTS.md` | 当前会话用户、当前助手 | 用户提出按模块物理拆分与必要注释诉求，助手提供多包 vs 单包独立目录选项及注释草案，用户确认“方案B” | 当前会话用户（真实身份未知） | 已确认（单包按模块目录物理拆分）；注释规范具体细则待用户后续按需调整 | 本节所引用户原话（“方案B”） |
| 具体条款细化：三条 Cordis 使用护栏（不可拔插内核、线性主循环、顶层 `ctx` 白名单）、`AGENTS.md` §10 四条闸门措辞、L1/L2/L3 自进化分层与注释细则 | 当前助手 | AI | 未单独取得用户对每条措辞的逐项确认 | 助手执行拟定（待用户在后续微设计卡阶段审阅调整） | [ADR-003](../adr/ADR-003-ts-cordis-trajectory-and-hitl-gate.md) 与本次文件变更 |

## 实现方式

1. **固化人机把控闸门与轨迹契约（[AGENTS.md](../../AGENTS.md)）**：
   - 更新 §1 现状说明（标注已选定 TypeScript + Cordis，指向 ADR-003）；
   - 修订 §3，将旧的“初期无需拆成多个包”更新为“单包内按模块目录物理拆分（独立目录 + 唯一 `index.ts` 出口，禁深层跨模块引用）”并补充必要注释规范；
   - 在 §6 增补“模型可见 = 已记录”的三层轨迹（`Round → Request → Record`）要求；
   - 新增 §10《人机把控闸门与双轨节奏》（两阶段闸门、Interface & Test First、暗假设显式披露、主干与实验双轨节奏）；
   - 保持 Loctek Spec 与 Personal Records 原文完全不动；核对 [CLAUDE.md](../../CLAUDE.md) 与 [.cursor/rules/loctek.mdc](../../.cursor/rules/loctek.mdc) 均仅引用 `AGENTS.md`，无内容漂移。
2. **沉淀正式架构决策（[ADR-003](../adr/ADR-003-ts-cordis-trajectory-and-hitl-gate.md)）**：
   - 记录 TypeScript + Cordis 选型理由、三条防失控护栏、三层轨迹账本铁律、人机把控闸门、备选方案取舍、代价与重新评估条件。
3. **升级架构蓝图并同步项目状态文档**：
   - 重写 [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md)，明确三层解耦模型（极薄不变内核 + Cordis 槽位/钩子层 + 声明式 Recipe 装配层）、顶层 `ctx` Service 白名单、三条 Cordis 护栏、三层轨迹契约与契约测试/自进化分层；
   - 同步更新 [README.md](../../README.md)、[docs/PROJECT.md](../../docs/PROJECT.md)、[docs/ROADMAP.md](../../docs/ROADMAP.md)、[docs/PRINCIPLES.md](../../docs/PRINCIPLES.md)（裁决 #3）与 [slides/README.md](../../slides/README.md)（登记待同步项）。

## 替代方案（已排除）

- **自研 ~150 行极简 `Scope/Disposer` 容器（方案 A）**：透明无外部依赖且不锁定语言，但需自行维护响应式依赖门控和级联生命周期；用户更熟悉 TS 且认可 Cordis 心智模型，故优先选择方案 B，并将“自研轻量容器”保留为 ADR-003 的回退与重评选项。
- **Go / Python 技术栈**：虽在系统编程或 AI 生态各有优势，但不及 TypeScript 贴合维护者前端经验与 Cordis 生态。
- **无保护的“绝对一切皆插件”**：把物理熔断、主循环控制流也开放给任意热拔插，在 AI 编码和未来自进化场景下极易导致隐式事件黑盒或误卸安全底线，故改为“不可拔插极薄内核 + Cordis 槽位插件化”。
- **初期即上多包 Monorepo（`pnpm workspaces`，方案 A）**：包级隔离更强但初期构建与 `tsconfig` 引用配置更重，用户明确选择单包内独立模块目录物理拆分（方案 B），保留后期平滑升级路径。

## 已知限制

- 仅完成了架构蓝图、ADR 与协作规范落地，**尚未初始化 `package.json`、TypeScript 配置或 Cordis 依赖，也未编写运行时代码与测试**。
- 首个端到端任务、Node/包管理器/测试框架选型、首个模型供应商协议及 JSONL Schema v1 字段细节尚未确定，留待下一轮“阶段 0 微设计卡”逐项由用户拍板。
- 人机把控闸门目前为文档规范约束，尚无自动化脚本或 CI 校验拦截。
- 用户表示尚未了解 Cordis 底层实现原理（如 Proxy / Fiber 内部机制），留待后续按需展开。

## 影响面

- 新增：`.changes/adr/ADR-003-ts-cordis-trajectory-and-hitl-gate.md`、本 session note 及个人关联记录。
- 修改：`AGENTS.md`（§1、§6、新增 §10，Loctek 原文未改动）、`docs/ARCHITECTURE.md`、`README.md`、`docs/PROJECT.md`、`docs/ROADMAP.md`、`docs/PRINCIPLES.md`、`slides/README.md`。

## 回滚计划

撤销 `.changes/adr/ADR-003-ts-cordis-trajectory-and-hitl-gate.md` 与本 session note，还原上述 7 个文档的对应改动即可回滚至“技术栈未定”状态；个人关联记录如需更正归属，按 `supersedes` 新增记录，不覆写历史文件。

## 关联文件

- [ADR-003](../adr/ADR-003-ts-cordis-trajectory-and-hitl-gate.md)
- [AGENTS.md](../../AGENTS.md)
- [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md)
- [docs/PRINCIPLES.md](../../docs/PRINCIPLES.md)
- [docs/PROJECT.md](../../docs/PROJECT.md)
- [docs/ROADMAP.md](../../docs/ROADMAP.md)
- [slides/README.md](../../slides/README.md)
