# Session Note: 持久化会话与断点恢复（微设计卡 #012 · `ctx.store`）

## 决策背景
此前 Harnevo 的 Web 会话与多轮上下文（`contextMessages`）全存于进程内存，服务重启即清空；CLI `harnevo chat` 亦不支持跨重启续聊；且当进程在任务执行中途崩溃或重启时，缺少基于落盘轨迹的未完成副作用核对与安全恢复规则。

## 用户决策
- 批准 **微设计卡 #012**（2026-12-27 用户确认全部 3 项推荐旋钮）：
  1. **存储介质**：零外部依赖原子 JSON 文件（`runs/sessions/<sessionId>.json`，`formatVersion: 1`，同目录临时文件 + `rename` 原子落盘，目录 `0o700` / 文件 `0o600`，写入前统一脱敏）。
  2. **能力范围**：完整能力——跨重启会话持久化、重启自动检测 `running` 中断轮次并核对未确认副作用（Fail-Closed，绝不静默重放有副作用工具）、人工确认后恢复/重试中断轮次、按轮次分叉会话（Fork）、删除会话，以及 CLI `harnevo chat --resume [id|latest]` 与 `/sessions` / `/resume` 续聊。
  3. **Web 默认打开行为**：重启后默认自动载入最近一次有内容的持久化会话；仅在无任何历史会话时自动新建空白会话。

## 实现方式
- **新增顶层槽位实现 `src/plugins/state-store/`（`ctx.store`）**：
  - `types.ts`：定义 `PersistedSession`（`formatVersion: 1`）、`PersistedTurn`（支持 `'interrupted'` 状态与 `TurnRecoveryInfo`）、`UnverifiedSideEffect` 与 `StateStore` 契约。
  - `recovery.ts`：扫描 `runs/*-<roundId>.jsonl` 核对工具配对；采用 Fail-Closed 策略——凡不在明确只读白名单（`read_file`/`list_dir`/`glob`/`grep`）内且未闭合或状态为 `unknown` 的工具调用，均标记 `hasUnverifiedSideEffects: true` 并附清单。
  - `file-store.ts`：实现 `FileStateStore`（路径防穿越、原子落盘、全量脱敏、损坏/未知版本隔离跳过）与 Cordis 服务 `StateStoreService`（`ctx.store`）。
- **Web 持久化、恢复、Fork 与删除（`src/web/`）**：
  - `WorkbenchSessionManager` 接入 `FileStateStore`：启动加载全部磁盘会话并执行中断检测（遗留 `running` 轮次转 `interrupted` 并落盘）；每次创建会话、提交问题、完成/取消轮次、Fork 或删除均原子同步磁盘；
  - 新增受同源与 `X-Harnevo-Token` 保护接口：
    - `POST /api/sessions/:id/turns/:turnId/resume`（若存在未核实副作用且未传 `confirmSideEffectsChecked: true`，强制返回 `409 side_effects_unverified`）；
    - `POST /api/sessions/:id/fork`（可选 `upToTurnId` 克隆独立会话分支）；
    - `DELETE /api/sessions/:id`（运行中会话返回 `409`，其余安全删除磁盘与内存记录）；
  - 前端展示中断恢复卡片（含未核实副作用告警勾选与一键重试）、轮次 Fork 按钮与会话删除按钮，重启后默认选中最近会话。
- **CLI 续聊支持（`src/cli/`）**：
  - `harnevo chat --resume [sessionId|latest]` 恢复历史多轮上下文并落盘保存新问答；REPL 内支持 `/sessions`、`/resume <id|latest>` 与 `/new`。

## 替代方案（已排除）
- **`node:sqlite` 单文件二进制库**：查询能力强但不便于学习型白盒项目直接用文本编辑器检查持久化状态；保留 `StateStore` 抽象接口以便未来无缝切换。
- **重启后静默自动重跑中断轮次**：违反 `AGENTS.md` §5/§6，可能重复执行 `write_file`/`edit_file`/`bash` 造成不可逆副作用；改为自动标 `interrupted` + 核对副作用后由用户显式恢复。

## 已知限制
- 单机本地开发使用，不引入跨进程分布式文件锁（单个工作区建议仅运行一个工作台进程）。
- `contextMessages` 仅保存已成功完成的 user/assistant 问答对，不将中断/失败轮次静默塞入后续上下文。

## 影响面
- 新增：`src/plugins/state-store/`。
- 调整：`src/web/`、`src/cli/`。
- 保留：`src/kernel/` 零改动；`CHK-001` 全部 Web 评测中心契约完整保留。

## 回滚计划
移除 `src/plugins/state-store/` 并恢复 `src/web/session-manager.ts` 与 `src/cli/` 中的内存会话初始化逻辑即可回滚至纯内存模式。
