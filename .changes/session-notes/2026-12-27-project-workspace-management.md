# Session Note: Project 项目与工作目录管理（微设计卡 #015）

## 决策背景
此前 Harnevo 仅支持在启动进程时绑定单一当前工作目录 `process.cwd()`，无法在本地 Web 工作台或运行中自由切换不同项目仓库，也缺少全局项目注册表与跨项目 `.env` 配置回退机制，导致切到其他业务仓库时需重启进程且面临缺少 `.env` 与污染外部仓库 Git 的痛点。

## 用户决策
- 批准 **微设计卡 #015**（2026-12-27 用户确认全部 3 项推荐旋钮）：
  1. **各项目数据存放位置**：外部项目默认存放于 `~/.harnevo/projects/<hash>/runs/`（零污染外部仓库 Git 状态）；目标目录若已存在本地 `runs/` 则兼容沿用（保护当前 Harnevo 仓库全部历史会话与轨迹）。
  2. **切换项目权限安全策略**：切换项目时强制清空全部免审批授权（`sessionGrants`），且权限模式自动回落至安全默认 `ask`，防止高权限或会话放行误带入新仓库。
  3. **工作目录选择交互方式**：同时提供 macOS 原生文件夹选择弹窗 + Web 路径输入与内置本地目录浏览器 + CLI `--workspace` / `-C` 与 REPL `/project` 命令。

## 实现方式
- **新增独立模块 `src/plugins/project-registry/`**：
  - `validator.ts`：目录存在性校验、`realpath` 规范化、高危系统目录硬拦截（`/`、`/etc`、`/System`、`/usr`、`/bin`、`/sbin`、`/var` 等）、Git 仓库与当前分支浅层探测、以及稳定 `projectId`（路径 SHA-256 前 12 位）与按项目隔离的 `runsDirectory` 推导（目标目录下已存在 `runs/` 时沿用本地，否则落 `~/.harnevo/projects/<projectId>/runs/`）；
  - `store.ts`：`ProjectRegistryStore` 原子持久化 `~/.harnevo/projects.json`（`formatVersion: 1`，目录 `0o700`、文件 `0o600`），支持登记/激活、列出（附 `exists` 与 Git 信息）、移除（绝不删除磁盘目录）；
  - `picker.ts`：macOS 原生文件夹选择弹窗封装（通过 `osascript` + `choose folder`，带超时与取消识别，零外部依赖）以及受控目录浏览函数（只列非隐藏常规目录或带显式浏览能力，拒绝系统敏感根）。
- **跨项目模型配置分层回退（`src/recipes/read-only/config.ts` & `src/recipes/unified/index.ts`）**：
  - `loadConfig(workspaceRoot, options?)` 升级为分层加载：**进程环境变量 > 目标项目 `.env` > 全局 `~/.harnevo/.env` > 可选启动回退目录 `.env`**，让用户切换到任意外部业务仓库时无需到处复制 API Key `.env`。
- **Web 服务端与热切换（`src/web/`）**：
  - `WorkbenchSessionManager` 支持动态 `switchProject(rawPath)` / `listProjects()` / `removeProject(projectId)`：切换前强制校验 `activeRun === null && pendingApproval === null`（否则返回 `409`），排空持久化、`dispose()` 旧 Runtime、强制清空授权并回落权限为 `ask`、切换 `workspaceRoot` / `runsDirectory` / `FileStateStore`、初始化新 Runtime 与新项目会话，并通过 SSE 广播 `project_switched` 事件；
  - `server.ts` 新增接口（写接口均受同源与 `X-Harnevo-Token` 保护）：
    - `GET /api/projects`（列出已登记项目与当前活跃项目）
    - `POST /api/projects/switch`（添加或切换至指定目录，返回最新状态与项目清单）
    - `POST /api/projects/pick`（macOS 原生文件夹选择弹窗，返回所选路径或取消标记）
    - `DELETE /api/projects/:id`（仅从注册表移除记录，禁止删除当前活跃项目或任意磁盘文件）
    - `GET /api/fs/browse?path=...`（受控本地目录浏览器，供 Web 端选择目录）
- **Web 前端（`src/web/ui/`）**：
  - 顶栏 `#workspace-badge` 升级为可点击的「项目切换器」按钮（展示当前项目名 + 切换箭头），打开项目弹窗：展示已登记项目卡片（名/Git 标识/路径/一键切换/移除）、macOS 原生「选择文件夹」按钮、手动路径输入与可点击下钻的目录浏览器；收到 `project_switched` SSE 后无缝刷新会话、轨迹、Skills、权限与 Token 徽章。
- **CLI 扩展（`src/cli/`）**：
  - `args.ts` & `runner.ts`：全命令（`web` / `chat` / `run`）支持 `--workspace <dir>` / `-C <dir>`；REPL 新增 `/project`（查看当前与最近项目）与 `/project <path>`（空闲时切换项目并自动落回 `ask`）。

## 替代方案（已排除）
- **把所有项目轨迹都写到 `<project>/runs/`**：会污染未在 `.gitignore` 中忽略 `runs/` 的外部业务仓库；改为外部项目默认存 `~/.harnevo/projects/<hash>/runs/`，已有本地 `runs/` 兼容沿用。
- **切项目保持 `full-auto` 或保留 `sessionGrants`**：容易把实验仓库的高权限误带入敏感业务仓库；改为强制清空授权并回落 `ask`。
- **要求每个项目目录手动复制 `.env`**：切换体验极差；改为分层回退支持 `~/.harnevo/.env` 与启动目录 `.env`。

## 已知限制
- 原生文件夹弹窗目前面向 macOS（`osascript`）；非 macOS 平台平滑退化为路径输入与内置目录浏览器。
- 单机本地工作台模型，同一时刻仅有一个活跃 Project Runtime（需同时运行多项目并行任务时可启动多个不同端口的 `harnevo -C <dir>` 实例）。

## 影响面
- 新增：`src/plugins/project-registry/`。
- 修改：`src/recipes/read-only/config.ts`、`src/recipes/unified/index.ts`、`src/web/`、`src/cli/`。
- 保留：`src/kernel/` 零改动；既有 `CHK-001` Web 评测中心与全部 25 文件 136 条单测零回归。

## 回滚计划
移除 `src/plugins/project-registry/` 并还原 `config.ts`、`session-manager.ts`、`server.ts`、`ui/` 与 `cli/` 中的项目切换增量即可回退为单目录模式。
