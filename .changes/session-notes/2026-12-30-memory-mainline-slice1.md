# Session Note: 融合记忆模块主干接入（Slice 1：双路径持久化引擎 + UnifiedRuntime + CLI/REPL）

## 决策背景

实验 001（`experiments/001-memory-profile-vs-mindmem/README.md`）验证了在零向量化、纯文件可审计架构下：
- 传统分层画像在线 2ms、总 Token 少 57%，但在隐式约束冲突与高噪挤压下出现较高 Realization Failure；
- MindMem（14 维结构化状态槽 + `scope` + `provenance` 溯源 + 在线 Mind 推理）将 SMR 提升至 92.31%、Know→Use Gap 砍半，但每轮同步调 Mind 带来 +1.94s 延迟与 2.35× 总 Token。

用户明确同意按「MindMem 结构化状态槽 + 快慢双路径召回」接入 Harnevo 主干，并确认了 Slice 1 的设计旋钮。

## 用户决策

用户于 2026-12-30 确认了微设计卡的 4 项核心旋钮：

1. **默认记忆模式**：默认 `auto`（常规明确任务走 2ms 快路径，活跃槽位超过容量拐点或命中隐式回指/模糊求助/高压情绪且词法弱命中时自动升档 Mind 推理）；同时支持 `off` / `fast` / `auto` / `mind` 四档切换。
2. **多项目存储作用域**：按项目隔离，存放在各项目专属 `<runsDirectory>/memory/`（`episodes.jsonl` + `mind-state.json`），切换项目自动切换记忆库，与会话/轨迹完全同源。
3. **后台巩固触发策略**：自动异步巩固——累计新增 4 轮（即 8 条 user/assistant 情节记录，或配置指定轮数）已完成对话后后台非阻塞触发巩固，同时支持手动触发巩固与退出/停机前优雅收口（受 `AbortSignal` 与单飞锁约束）。
4. **两阶段交付节奏**：
   - **Slice 1（本次）**：`memory-mindmem` 快慢双路径 + 磁盘持久化与槽位 CRUD + `UnifiedRuntime` 集成 + CLI `--memory` 参数与 REPL `/memory` 指令 + 行为单测；
   - **Slice 2（后续）**：Web 工作台顶栏开关、白盒记忆面板、溯源抽屉与轨迹召回卡片。

## 实现方式

- **防测试脚本污染与 Eval 隔离原则**：
  - 真实运行（未注入自定义测试 `model` 替身）默认开启 `memoryMode = 'auto'`；
  - 当测试或 Eval 注入 `options.model` 替身且未显式传入 `memoryMode` / `memory` 时，默认回落为 `off`，确保既有 156 条单测与 25 道 Eval 种子任务的脚本化 `FakeModel` 请求序列与零污染基线不被破坏；测试中显式传 `memoryMode: 'auto' | 'fast' | 'mind'` 即可完整测试真实路径。
- **`src/plugins/memory-mindmem/` 扩展**：
  - 新增 `MemoryMode = 'off' | 'fast' | 'auto' | 'mind'`；
  - `fast` 路径：零模型调用，确定性选取活跃硬约束槽位（`relationship.boundaries` / `shared.project_rules` / `role.principles` / `relationship.open_loop`）+ 词法命中的相关槽位 + 共享 BM25 Top-K 原始情节；
  - `auto` 路由：优先 `fast`，满足以下任一条件自动升档 `mind`：活跃槽位数 > `autoMindSlotThreshold`（默认 12），或输入命中隐式回指/模糊求助/高压情绪触发词且 BM25 词法最强分弱（或命中过少）；
  - 持久化：`episodes.jsonl`（追加写 + 脱敏 + 损坏行跳过）与 `mind-state.json`（临时文件 + 原子 `rename` + `formatVersion: 1`）；支持 `loadFromDisk()`、`deleteSlot(id)`、`clear()`、`formatMarkdown()`。
- **`src/recipes/unified/index.ts`**：
  - 使用 `MemoryContextBridge` 无侵入包裹 `ContextPolicy`；不改动极薄内核 `src/kernel/`；
  - 单轮 `completed` 后脱敏记录 user/assistant 情节（失败/取消/错误轮次不入库），累计达到 `autoConsolidateEveryTurns`（默认 4 轮）后单飞异步巩固；
  - `dispose()` 中止并等待在途巩固安全退出；单轮运行中禁止 `setMemoryMode`。
- **`src/cli/`**：
  - `args.ts`：为 `web`、`chat`、`run` 统一支持 `--memory off|fast|auto|mind`；
  - `runner.ts`：透传 `memoryMode` 至 `createUnifiedRuntime` 与 `startWorkbenchServer`；REPL 内新增 `/memory [status|mode <off|fast|auto|mind>|consolidate|delete <id>|clear]`，并在退出前安全收口未巩固轮次。

## 替代方案（已排除）

- **在 `src/kernel/loop.ts` 内硬编码记忆调用**：违背极薄不变内核护栏；通过 `ContextPolicy` 包装 + Recipe 生命周期回调即可零改动内核实现完整闭环。
- **跨项目全局共享记忆文件**：容易造成不同业务仓库的架构规范/红线串台；用户明确选择按项目隔离在 `<runsDirectory>/memory/`。

## 已知限制

- Slice 1 暂未改动 Web 前端页面（`--memory` 会记录并透传给服务端配置项，Web 可视化记忆面板留待 Slice 2 独立交付与验收）。
- 自动异步巩固依赖主模型生成合法 JSON；若网络抖动或输出非法 JSON，Fail-Safe 保留旧状态不丢数据，下次巩固重试。

## 影响面

- 修改：`src/plugins/memory-mindmem/`、`src/recipes/unified/index.ts`、`src/cli/args.ts`、`src/cli/runner.ts`、`src/web/types.ts`、`src/web/session-manager.ts`（仅透传可选 `memoryMode` 配置，不改前端 UI）。
- 不修改：`src/kernel/`、现有 25 道 Eval 种子任务。

## 回滚计划

通过 `--memory off` 可一键退回零记忆基线；如需代码级回滚，移除 `UnifiedRuntime` 与 CLI 中的 `memory` 接线即可。
