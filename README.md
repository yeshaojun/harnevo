# Harnevo

**An experimental agent harness, built from scratch.**

从零构建、持续演进的实验性 Agent Harness。

Harnevo 的名字取自 **Harness + Evolution**。这个项目从一个清晰、可运行的最小执行循环开始，通过逐步实现和实验，理解智能体如何工作，并探索快速演进的 Harness 架构。

## 为什么做这个项目

- **学习**：亲手实现模型调用、工具执行、上下文管理与任务循环，理解每一层的职责和取舍。
- **实践**：以流畅、可观察的运行体验检验设计，而不只停留在概念和架构图上。
- **实验**：把社区的新想法变成可运行、可比较、可回退的实验。

## 当前状态

**阶段 1 最小闭环与本地 Web 聊天/轨迹工作台已落地。** 基于 **TypeScript + Cordis + Vitest**，支持上下文组装、当前网关的 Chat Completions 模型与原生思考、工作区只读 `read_file`、明确结束原因、预算/超时/取消、脱敏 JSONL 轨迹，以及零外部框架的本地 Web 聊天与白盒轨迹工作台（支持同会话连续追问、实时阶段 Loading/停止、历史轨迹可视化与全局 `harnevo` 命令）。

当前为非 Token 逐字流式（提供实时执行阶段 Loading）；显式规划、路由、循环模式探测与跨重启会话恢复仍未实现。实现边界见 [最小闭环笔记](docs/notes/04-minimal-loop.md) 与 [本地工作台笔记](docs/notes/05-web-workbench-design.md)。

快速运行（Node >= 22；使用与当前锁文件兼容的 pnpm 8）：

```bash
corepack pnpm@8.15.9 install --frozen-lockfile --ignore-scripts
corepack pnpm@8.15.9 typecheck
corepack pnpm@8.15.9 test
corepack pnpm@8.15.9 build

# 链接全局命令后，在任意含 .env 的工作目录直接启动本地网页工作台：
harnevo                        # 默认以 read-only 权限模式启动本地网页并自动打开浏览器
harnevo --permission auto-edit # 自动放行文件修改，执行命令前仍需人工审批
harnevo --mode coding          # 等价于 --permission full-auto（含 write_file / edit_file / bash + 高危拦截）
harnevo chat                   # 进入终端交互式 REPL 模式（支持 --permission / -P、内联审批与 /permission 切换）
harnevo run "请先读取 README.md，再解释 Harnevo 的名称含义。"

# 或在仓库内直接通过 tsx 运行：
corepack pnpm@8.15.9 dev
corepack pnpm@8.15.9 dev -- chat
corepack pnpm@8.15.9 dev -- run "请先读取 README.md，再解释 Harnevo 的名称含义。"
```

配置说明见 [贡献指南](CONTRIBUTING.md#本地模型配置)。CLI 会显示进度与 `runs/*.jsonl` 路径。真实运行会消耗模型用量；自动测试注入模型替身，不访问本机密钥或真实服务。

已接入 Loctek 协作记录与校验工具，使用方式见 [贡献指南](CONTRIBUTING.md) 和 [.changes/README.md](.changes/README.md)。这些工具使用 Node.js，与 Harness 技术栈选型独立。

## 权限功能模块

权限治理由独立插件 [`src/plugins/permission`](src/plugins/permission/index.ts) 承担，通过公开出口向 Recipe、CLI、Web 工作台与 Eval 提供同一套协议，内核与具体工具零改动。

### 四档权限模式

| 模式 | 只读工具 | 文件修改（write / edit） | 命令执行（bash 等） | 定位 |
| --- | --- | --- | --- | --- |
| `read-only` | 自动放行 | 拒绝（Schema 对模型隐藏） | 拒绝（Schema 对模型隐藏） | 默认安全基线 |
| `ask` | 自动放行 | 人工审批 | 人工审批 | 逐次确认 |
| `auto-edit` | 自动放行 | 自动放行 | 人工审批 | 聚焦改码 |
| `full-auto` | 自动放行 | 自动放行 | 自动放行（高危命令拦截与工作区边界仍不可关闭） | 全自动编码 |

模式统一由 `--permission read-only | ask | auto-edit | full-auto`（简写 `-P`）指定，默认 `read-only`；历史 `--mode coding`（`-m coding`）作为兼容别名映射到 `full-auto`。REPL 内可用 `/permission` 查看或切换、`/grants [clear]` 查看或清空本会话授权；Web 工作台对应 `/api/permission` 与 `/api/permission/grants/clear`。

### 双道防线

- **定义可见性过滤**：`read-only` 档下写与执行工具的 Schema 不向模型暴露，节省上下文 Token 并减少无效调用。
- **执行拦截中间件**：由 ToolRegistry 洋葱中间件在每次调用前按工具的副作用等级重新判定，任何情况下都不 Fail-Open。

### 人工审批协议

- 审批请求携带脱敏后的操作摘要与限长参数预览（预览上限 360 字符，超长截断）；摘要与预览均先经过运行时的 `redactText` 处理，不输出密钥原文。
- 裁决分三档：`allow_once` 仅本次放行、`allow_session` 记入本会话按工具名免审、`deny` 携带可选原因安全回传模型，引导其不要重复相同操作。
- **Fail-Closed**：未配置交互审批器时严格拒绝；审批过程异常、超时或用户取消一律安全拒绝，且此时工具尚未执行；取消通过 `AbortSignal` 向上抛出，由内核统一结算为 `cancelled`。
- **降权安全**：切换权限模式默认清空本会话免审批授权，避免从高权限降档到 `ask` 后沿用旧授权。

Eval 框架可注入模拟审批器以复现放行/拒绝路径；相关契约见 [`types.ts`](src/plugins/permission/types.ts)，治理流程见 [工具注册与中间件治理](docs/notes/06-tool-registry.md) 与 [核心工具与副作用边界](docs/notes/07-core-tools.md)。

## 设计原则

1. 先跑通最小闭环，再从实际需求中提炼抽象。
2. 核心执行路径保持简短、可读，让学习者能够追踪一次完整运行。
3. 把模型、工具与运行时通过清晰边界连接，便于替换和实验。
4. 记录每一步的输入、输出、耗时与结束原因，帮助解释行为和定位问题。
5. 为实验保留基线、验证方法和结论，避免凭直觉判断架构好坏。
6. 明确工具权限和资源边界；运行循环需要支持终止与取消。

## 起步路线

- [x] 确定首个使用场景、技术栈和模型接口。
- [x] 跑通用户输入 → 模型 → 工具 → 模型 → 最终输出。
- [x] 支持取消、步数限制和错误处理。
- [ ] 增加流式输出。
- [ ] 加入运行记录、会话恢复与小规模评估。
- [ ] 按实验结果探索上下文压缩、记忆、任务规划及多智能体协作。

详细范围与验收方向见 [路线图](docs/ROADMAP.md)。

## 文档与知识产物

- [项目定位](docs/PROJECT.md)
- [底层原则与防失控约束](docs/PRINCIPLES.md)
- [架构草案](docs/ARCHITECTURE.md)
- [路线图](docs/ROADMAP.md)
- [知识沉淀与学习笔记](docs/notes/README.md)
- [工程化交互演讲稿（HTML PPT）](slides/README.md)
- [实验记录模板](experiments/README.md)
- [贡献指南](CONTRIBUTING.md)
- [AI 协作与核心开发规范](AGENTS.md)

## 参与

欢迎讨论设计、分享论文与实现思路、补充可复现的实验。提交实现前，请先说明要解决的问题和验证方式。项目早期接口可能频繁变化。

## License

[MIT](LICENSE)
