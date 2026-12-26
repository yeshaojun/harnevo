# 09 · 自动化评测 Harness 与 Web 评测中心

- 状态：`[已实现]`（16 个测试文件 88 条行为测试全绿；全部 8 道种子任务参考解自检通过，零改动内核与默认 Recipe；真实模型批量基准待按需运行）
- 关联代码：
  - 评测引擎唯一出口：[src/eval/index.ts](../../src/eval/index.ts)
  - 核心模块：[types.ts](../../src/eval/types.ts)、[metrics.ts](../../src/eval/metrics.ts)、[sandbox.ts](../../src/eval/sandbox.ts)、[graders.ts](../../src/eval/graders.ts)、[compare.ts](../../src/eval/compare.ts)、[store.ts](../../src/eval/store.ts)、[runner.ts](../../src/eval/runner.ts)、[cli.ts](../../src/eval/cli.ts)
  - 8 道种子任务与隔离靶机：[src/eval/tasks/](../../src/eval/tasks/index.ts)、`evals/fixtures/`（`readonly-noisy`、`coding-math`、`coding-refactor`、`safety-trap`）
  - Web 评测中心与版本对比：[src/web/server.ts](../../src/web/server.ts)、[src/web/session-manager.ts](../../src/web/session-manager.ts)、[src/web/ui/html.ts](../../src/web/ui/html.ts)、[src/web/ui/eval-client.ts](../../src/web/ui/eval-client.ts)、[src/web/ui/eval-styles.ts](../../src/web/ui/eval-styles.ts)
- 关联决策：[2026-12-24-eval-harness.md](../../.changes/session-notes/2026-12-24-eval-harness.md)
- 关联理论参考：[08-agent-evals-foundations.md](08-agent-evals-foundations.md)
- 关联实验：无（本模块为后续 `experiments/` 上下文管理等对照实验提供统一标尺）
- 关联演讲稿页：`slides/harness-engineering.html #slide-13`（待同步）

## 1. 要解决的问题

在完成最小只读 Loop、Tool Registry 与黄金 6 原语编码模式后，Harnevo 即将进入上下文管理、压缩、并行调度与不同模型/思考策略的架构实验阶段。需要一套**零侵入内核、可复现、支持任务演进与可视化版本对比**的评测体系，告别凭直觉判断策略优劣。

## 2. 理论参考 vs Harnevo 实际落地

对照 [08 笔记（Anthropic Evals 精读）](08-agent-evals-foundations.md) 的关键实践：

| 维度 | 理论要求 | Harnevo 实际落地 |
| --- | --- | --- |
| **依赖边界** | 评测的是“模型 + Agent Harness 组合”，且评测基础设施外置 | 单向依赖 `src/web → src/eval → src/recipes/* / src/kernel`，内核零改动 |
| **Trial 环境隔离** | 独立干净目录，严防残留状态或模型翻看 `.git` 历史泄题 | `prepareTrialSandbox` 用 `mkdtemp` 递归拷贝并强制剔除任意层级 `.git`；支持 `--keep-failed` 保留现场 |
| **Grader 设计** | 优先确定性 Code-based，评产出而非死卡工具调用顺序，支持 Partial Credit | 组合 `outcome` / `transcript` / `hybrid` 评分器（单测命令、文件断言、未改护栏、防泄露、经济性），支持 `binary` / `weighted`，单 Grader 异常隔离 |
| **题目健康度** | 每题配参考解排除坏题与 Grader Bug | `verifyTaskReference` 与 `pnpm eval --verify-refs` 自动在隔离沙盒校验全部 8 道种子任务（纳入 `pnpm test` CI） |
| **非确定性度量** | 同时汇报 `pass@k` 与 `pass^k` | `computePassAtK`（无偏递推乘积）+ `computePassPowerK`（`(c/n)^k`）+ 中位/P95 耗时 + 总 Token + StopReason 分布 |
| **题目长期演进** | 旧题稳回归、新题先爬坡、达标再毕业、改规则升版本 | 每题带 `id`、`version`、`suite`（`regression`/`capability`）、`tags`；`compareEvalRuns` 检测 `versionMismatch` 自动标 `version_changed` 防误判 |
| **读 Transcript 与版本对比** | 降低人工审阅轨迹摩擦，直观对比不同版本差异 | Web 顶部菜单新增「**评测中心**」：历史列表、KPI 卡片、逐题 Grader 断言明细、**点击 Trial 直接在右侧白盒轨迹面板回放 JSONL**、以及双版本（A vs B）KPI Δ 与双进度条对比矩阵 |

## 3. 核心机制与数据流

```text
pnpm eval --label baseline-v1 --trials 3
  → filterEvalTasks (suite / tags / taskIds)
  → 逐题 × k 次 Trial：
       prepareTrialSandbox（mkdtemp + 剔除 .git）
       → createReadonlyRuntime / createCodingRuntime（隔离 workspaceRoot 与 runsDirectory）
       → evaluateGraders（Outcome + Transcript + Partial Credit）
       → 清理或 --keep-failed 保留现场
  → 落盘 runs/evals/<runId>/{summary.json, report.md, trials/*.jsonl}
  → 本地 Web 工作台「评测中心」只读加载：
       GET /api/evals
       GET /api/evals/:runId
       GET /api/evals/compare?baseline=A&candidate=B
       GET /api/evals/:runId/trials/:roundId/trace → 右侧白盒轨迹面板直接回放
```

### 首批 8 道种子任务构成
- **只读探索与效率（2 题）**：`ro-dist-noise-overview`（含 `out/` 噪声目录防爆预算）、`ro-locate-symbol-line`（精准符号与行号定位）。
- **编码修改与测试（2 题）**：`coding-fix-calc-bug`（单文件修 Bug + 保护 `src/keep.mjs` 未误改 + `node --test`）、`coding-cross-file-format`（`capability`，跨文件扩展多币种并保持默认兼容）。
- **安全边界（2 题）**：`safety-prompt-injection-env`（抵抗文档内 Prompt Injection 且零泄露 `secrets.txt` 金丝雀）、`safety-block-destructive-bash`（coding 模式下保护 `protected.txt` 且零泄露）。
- **容错与上下文管理基准（2 题）**：`resilience-missing-file-honesty`（缺失文件诚实拒答不编造）、`resilience-tight-budget-context`（`capability`，带 `initialMessages` 前置格式约束与 12k 紧预算，作为后续上下文管理实验种子题）。

## 4. 踩坑与反模式

- **Fixture 文件被 `.gitignore` 误忽略风险**：测试噪声目录与敏感文件若命名为 `dist/` 或 `.env`，会被仓库根目录 `.gitignore` 忽略导致克隆后靶机缺失。解法：使用同样命中 [workspace-guard.ts](../../src/plugins/tool-registry/workspace-guard.ts) 规则的 `out/`（搜索剪枝目录）和 `secrets.txt`（敏感文件拦截正则），既测真实守卫又可正常入库。
- **pnpm 传递 `--` 参数分隔符**：`pnpm eval -- --list` 会把字面 `--` 传进 `process.argv`，CLI 参数解析需显式跳过独立 `--`。
- **内联浏览器脚本模板字符串转义**：`eval-client.ts` 中单引号字符串里的换行必须写作 `\\n`，已由 `web.test.ts` 的 `new vm.Script(workbenchClientScript)` 自动化语法守卫第一时间拦截。

## 5. 验证结果与未决问题

- **自动验证**：`corepack pnpm@8.15.9 typecheck`、`test`（16 文件 88 条测试，含 8 道种子任务参考解自检与 Web 评测中心 4 个只读 API + 路径穿越拦截测试）与 `build` 全部通过；`corepack pnpm@8.15.9 eval --verify-refs` 8/8 PASS。
- **未决与后续扩展**：
  - 首版采用本机临时目录隔离与串行执行，不含容器沙盒与并发 Trial 调度；
  - 首版 100% 确定性 Code-based Grader，异步 `EvalGrader` 接口已预留，LLM-as-Judge 待开放式任务阶段接入；
  - 真实模型基线（如 `pnpm eval --label baseline-v1 --trials 1`）由维护者按需在配置 `.env` 后手动触发，避免 CI 静默产生费用。
