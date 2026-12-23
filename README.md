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
harnevo                       # 默认以 read-only 模式启动本地网页并自动打开浏览器
harnevo --mode coding         # 显式开启 coding 模式（含 write_file / edit_file / bash + 高危拦截）
harnevo chat                  # 进入终端交互式 REPL 模式（支持 --mode coding）
harnevo run "请先读取 README.md，再解释 Harnevo 的名称含义。"

# 或在仓库内直接通过 tsx 运行：
corepack pnpm@8.15.9 dev
corepack pnpm@8.15.9 dev -- chat
corepack pnpm@8.15.9 dev -- run "请先读取 README.md，再解释 Harnevo 的名称含义。"
```

配置说明见 [贡献指南](CONTRIBUTING.md#本地模型配置)。CLI 会显示进度与 `runs/*.jsonl` 路径。真实运行会消耗模型用量；自动测试注入模型替身，不访问本机密钥或真实服务。

已接入 Loctek 协作记录与校验工具，使用方式见 [贡献指南](CONTRIBUTING.md) 和 [.changes/README.md](.changes/README.md)。这些工具使用 Node.js，与 Harness 技术栈选型独立。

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
