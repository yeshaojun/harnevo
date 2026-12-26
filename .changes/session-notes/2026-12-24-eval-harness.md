# Session Note: 最小评测 Harness（微设计卡 #008）与 Web 可视化评测中心决策

## 决策背景
随着 Harnevo 完成最小只读闭环、Tool Registry 与黄金 6 原语编码模式，下一步准备进入上下文管理等架构实验。为避免凭直觉调优与回归盲飞，项目结合 Anthropic《Demystifying evals for AI agents》（已沉淀为 `docs/notes/08-agent-evals-foundations.md`）规划自动化评测体系，并明确评测项随能力演进的更新机制。

## 用户决策
- 批准 **微设计卡 #008（Slice E1：最小评测 Harness）**，按推荐选型执行：
  1. **首批任务规模**：最小 Eval Runner + 8 道种子任务（覆盖只读探索与效率、编码 Fail-to-Pass、安全边界与防注入、容错与诚实拒答，各 2 题，并配参考解自检）。
  2. **任务定义格式**：TypeScript 声明式定义（含 `id`/`version`/`suite`/`tags`/`referenceSolution`，支撑“旧题稳基线、新题先爬坡、达标再毕业”的演进方式）。
  3. **命令行入口**：独立脚本入口 `pnpm eval`（不污染用户态 `harnevo` CLI），支持 `--suite`/`--tag`/`--task`/`--recipe`/`--trials`/`--compare`/`--keep-failed`/`--dry-run`。
  4. **Grader 策略**：首版 100% 确定性 Code-based Grader（Outcome + 约束型 Transcript + Partial Credit，绝不死卡工具调用顺序），接口预留异步扩展点以便后续接入 LLM-as-Judge。
- **用户新增明确要求（Web 可视化评测与版本对比）**：
  - 评测结果与不同版本/运行的对比必须在本地 Web 工作台中可视化展示，通过网页菜单即可查看历史评测列表、单次任务与 Grader 明细、直接回放任意 Trial 的脱敏轨迹，以及双版本/双运行的可视化指标与逐题差异对比。

## 实现方式
按 `AGENTS.md` §10 两阶段闸门与“先契约与测试、后填实现”拆分为 3 个原子切片，严禁修改 `src/kernel/` 与现有 `src/recipes/*` 默认行为：
- **Slice E1-A（契约与测试先行）**：
  - `src/eval/types.ts` 与 `src/eval/index.ts` 定义任务、Grader、Trial、RunSummary（`formatVersion: 1`）、版本感知对比 `EvalComparison` 及只读磁盘读取器契约（依赖方向：`src/web -> src/eval -> src/recipes / src/kernel`，零循环依赖）。
  - `src/eval/eval.test.ts` 编写 FakeModel 契约行为测试（`pass@k`/`pass^k`、沙盒隔离与剥离 `.git`、Grader 计分与部分得分、参考解校验、单 Trial 故障隔离、版本感知 A/B Diff、只读存储路径防穿越）。
- **Slice E1-B（内核外挂实现与种子任务）**：
  - 填充 `src/eval/` 实现、`evals/fixtures/` 与 `evals/tasks/`（8 道种子任务 + 参考解）及 `pnpm eval` 脚本，全部测试转绿并做小规模真实模型冒烟验收。
- **Slice E1-C（Web 评测中心可视化菜单）**：
  - 在 `src/web/` 扩展只读评测 API（`/api/evals`、`/api/evals/:runId`、`/api/evals/compare`、`/api/evals/:runId/trials/:roundId/trace`）与前端顶部导航菜单（`对话与轨迹` | `评测中心`），支持运行列表、单次评测详情、点击 Trial 直接调起现有白盒轨迹面板回放、以及任意两次运行的可视化 KPI Δ 卡片与逐题对比视图。

## 替代方案（已排除）
- **直接使用外部重型评测平台（Harbor / Braintrust / LangSmith 等）**：当前阶段 Harnevo 是零框架学习型实验底座，引入外部服务或容器编排过重；先以 `mkdtemp` 轻量隔离与标准 JSON 产物起步，未来需要再按需对接。
- **YAML/JSON 纯配置定义任务**：首版需要表达灵活的文件/单测/轨迹断言，引入 YAML 解析器与 DSL 反而增加维护成本；先用 TS 声明式任务，后续可平滑外挂薄加载器。
- **首版直接接入 LLM-as-Judge**：增加成本与非确定性噪音，且首批只读/编码/安全种子任务均可确定性验证；留待开放式任务切片再接入。
- **修改旧题提高难度代替新增任务**：会破坏跨版本基线可比性；改为保留旧题于 `regression`、新能力先写低通过率 `capability` 题并随稳定后毕业，仅在题目本身有歧义或 Grader 有 Bug 时修正并递增 `version`。

## 已知限制
- 首版沙盒基于本机临时目录拷贝隔离（剔除 `.git`），不含 OS/容器级网络或文件系统硬隔离，不适合直接运行不受信任的高危外部仓库代码。
- 首版不含 LLM-as-Judge 与多线程并发 Trial 调度（先串行保稳定性与速率可控）。
- Web 评测中心首版定位为只读结果展示、版本对比与轨迹回放（不从网页端直接触发高费用批量真实模型评测，避免误点烧预算）。

## 影响面
- 新增模块：`src/eval/`、`evals/fixtures/`、`evals/tasks/`。
- 后续扩展：`package.json`（新增 `eval` 脚本）、`src/web/`（新增评测中心只读 API 与菜单视图）、`docs/notes/09-eval-harness.md` 与 `slides/README.md`。
- 不影响：`src/kernel/`、`src/plugins/*` 与现有 `read-only` / `coding` 运行行为。

## 回滚计划
本特性为纯增量外挂模块：删除 `src/eval/`、`evals/`，还原 `package.json` 中的 `eval` 脚本与 `src/web/` 中的评测中心只读路由/菜单即可完全回滚，不影响主循环与现有聊天/轨迹工作台。
