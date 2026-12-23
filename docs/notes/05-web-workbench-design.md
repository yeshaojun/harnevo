# 05 · 本地聊天与轨迹工作台

- 状态：`[已实现]`（首版端到端闭环已完成本地单测、构建、全局 CLI 链接与浏览器页面校验；真实模型多轮对话待用户在本地工作台实测）。
- 基线：最小只读 Loop、原生思考和 JSONL 已验证；现已接入本地 Web 工作台、全局 `harnevo` 命令与同会话内存连续追问。
- 决策来源：[会话记录](../../.changes/session-notes/2026-12-23-web-workbench.md)（2026-12-23 用户确认 1A / 2A / 3A 全部推荐方案）。

## 实装模块与入口

- 内核与安全轨迹出口：[src/kernel/loop-types.ts](../../src/kernel/loop-types.ts)、[src/kernel/loop.ts](../../src/kernel/loop.ts)（增加可选 `initialMessages` 与 `roundId`）、[src/plugins/trace-jsonl/index.ts](../../src/plugins/trace-jsonl/index.ts)（`onRecord` 统一改为落盘成功后派发同一份已脱敏记录）、[src/recipes/read-only/index.ts](../../src/recipes/read-only/index.ts)（暴露 `ReadonlyRuntime.runWithHistory` 与 `onRedactedRecord`）。
- 本地 Web 工作台：[src/web/index.ts](../../src/web/index.ts)、[src/web/server.ts](../../src/web/server.ts)（Node 原生 HTTP + SSE，仅绑定回环地址，同源与 `X-Harnevo-Token` 写鉴权）、[src/web/session-manager.ts](../../src/web/session-manager.ts)（单任务锁、同会话成功问答上下文、SSE 断线补发）、[src/web/trace-store.ts](../../src/web/trace-store.ts)（只读扫描 `runs/*.jsonl`，容忍截断/未结束日志）、[src/web/ui/](../../src/web/ui/html.ts)（Observatory Atelier 双主题工作台与安全 Markdown 渲染器）。
- 全局 CLI 入口：[src/cli/args.ts](../../src/cli/args.ts)、[src/cli/runner.ts](../../src/cli/runner.ts)、[src/cli/index.ts](../../src/cli/index.ts)、[package.json](../../package.json)（`bin.harnevo` 指向 `dist/cli/index.js`，已通过软链注册至 `/opt/homebrew/bin/harnevo`）。

## 微设计卡（已确认基线）

**问题与边界**：让使用者从工作目录启动 Harnevo，在网页提问、等待、停止并查看真实执行轨迹。复用现有模型、只读工具、预算与结束策略，不增加任务规划、模型路由、写工具、自动恢复或 Token 流式输出。

| 决策旋钮 | 建议默认值与备选 |
| --- | --- |
| 入口 | `harnevo` 启动本地服务并打开网页；`harnevo chat` 进入终端问答并提供网页轨迹链接；保留 `harnevo run "问题"`。默认 REPL 改为显式 chat 是一次有意的行为变化。 |
| 全局使用 | 本地构建后链接全局 bin，暂不发布 npm；以启动时 cwd 作为工作区，读取该目录的 `.env` 和 `runs/`，不误用安装目录。 |
| 页面 | 左侧会话列表，中间聊天与输入框，右侧当前回答的轨迹；窄屏改为聊天/轨迹切换。可选工具事件、请求参数、脱敏上下文与 JSON；无原始思考正文。 |
| 对话 | 推荐同一会话支持连续追问，历史保存在服务进程内；服务重启后旧轨迹可查看，不能继续旧会话。仅把成功完成的用户问题/最终回答加入后续上下文；失败/取消保留在 UI 与轨迹，不隐式变成后续模型上下文。超容量明确提示新建会话，不静默裁剪。备选：首版仍每问独立。 |
| Loading | 显示模型请求、工具执行、整理回答、累计耗时与停止按钮。思考标注启用状态及供应商实际返回的用量；无数据记为未知。 |
| 服务与事件 | Node HTTP + 轻量浏览器 TypeScript/CSS，首版不引入 Web 框架和数据库。HTTP 提交/停止、SSE 推送持久化后脱敏的有序事件；依据 Round/seq 补发，断线不重跑。 |
| 轨迹 | 现有 JSONL 作为事实来源；原始 `onRecord` 不可直通网页。统一脱敏 DTO 后落盘与推送，未知格式/截断记录显示为不完整。聊天最终回答也走明确的安全展示边界，Markdown 禁原始 HTML。 |
| 并发与权限 | 单服务同时只运行一个任务；多标签页共享忙碌状态。仅绑定 127.0.0.1；写命令校验同源与会话凭据，前端不接触模型密钥、任意目录或原始回调。 |

**依赖与数据流**：浏览器 / CLI → 本地会话服务 → 只读 Recipe → kernel；JSONL 脱敏记录 → 查询 / SSE → 轨迹视图。新增外层目录分别经 `index.ts` 暴露接口；内核不依赖 Web。会话 ID 关联多个 Round，但不改变单 Round 的执行职责。浏览器只持有当前本地 UI 会话信息；不引入持久化会话格式。

**异常与边界**：配置缺失给出可操作提示；自动选空闲端口并打印实际 URL，打开浏览器失败仍可手动访问；模型/工具失败、预算耗尽与取消均显示现有结束原因。关闭网页不等于停止任务，显式停止向模型与工具传递取消；关闭服务先取消再排空轨迹。刷新与 SSE 重连只能补事件，不能重新提交任务。单轮未结束的日志只读标为“不完整”。

**验收用例**：① 全局命令在另一目录正确读取该目录配置；② 网页提问→真实模型→read_file→最终回答，阶段可见且对应同一 JSONL；③ 同会话追问能引用前文，新会话隔离；④ 停止、超时、模型失败、工具失败及达到限制均有明确终态；⑤ 刷新/断线重连不产生额外模型或工具调用；⑥ 密钥/原始思考不进入 HTML、HTTP、SSE，恶意 Markdown 不执行；⑦ 原 `run` 与既有 54 条测试保持通过。

**交付顺序**：先确认本卡与交互方向；再交会话/HTTP/安全事件接口和关键行为测试，经 Code Gate 确认后实现一个网页闭环，最后接全局 bin 与终端共享入口。每步更新事实状态，草图不算产品验收。

## 参考与后续验证

[npm bin 文档](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/) 说明可执行入口与 shebang；[MDN SSE 文档](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events) 支持采用服务器向浏览器的单向事件流。所选方案的实际断线、背压与构建打包行为仍须通过契约测试验证。
