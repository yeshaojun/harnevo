# 07 · 核心工具集（黄金 6 原语与双模式边界）

- 状态：`[已实现]`（14 个测试文件 78 条行为测试全绿；`read-only` 默认只读安全与 `coding` 显式编码模式双轨运行）
- 关联代码：
  - 共享守卫：[src/plugins/tool-registry/workspace-guard.ts](../../src/plugins/tool-registry/workspace-guard.ts)
  - 只读探索：[tool-read-file](../../src/plugins/tool-read-file/index.ts)、[tool-glob](../../src/plugins/tool-glob/index.ts)、[tool-grep](../../src/plugins/tool-grep/index.ts)
  - 受控修改与执行：[tool-write-file](../../src/plugins/tool-write-file/index.ts)、[tool-edit-file](../../src/plugins/tool-edit-file/index.ts)、[tool-bash](../../src/plugins/tool-bash/index.ts)
  - 装配与双模式入口：[recipes/read-only](../../src/recipes/read-only/index.ts)、[recipes/coding](../../src/recipes/coding/index.ts)、[src/cli/args.ts](../../src/cli/args.ts)、[src/web/session-manager.ts](../../src/web/session-manager.ts)
- 关联演讲稿页：`slides/harness-engineering.html #slide-05` / `#slide-06` / `#slide-11`（待同步）

## 1. 要解决的问题

仅有单个只读 `read_file` 无法支撑“搜索定位 → 局部修改 → 运行测试验证”的完整 Coding Agent 闭环；同时引入写入与命令执行后，必须守住工作区边界、防止盲改覆盖与破坏性命令，并避免静默放开默认只读权限。

## 2. 理论参考 vs Harnevo 实际落地

参考 Claude Code / OpenCode 黄金 6 原语与 [00-harness-foundations.md §04–06, §11](00-harness-foundations.md)：

| 工具 / 组件 | 副作用 | 动态并发安全 | 核心工程细节 |
| --- | --- | --- | --- |
| `read_file` | `read_only` | `true` | 行号前缀、`offset`/`limit` 分页、64 KiB 上限、二进制拦截 |
| `list_dir` | `read_only` | `true` | 单层目录与文件一览（目录带 `/`），默认省略构建产物，1 步看清项目骨架 |
| `glob` | `read_only` | `true` | 零依赖通配符（`*`/`**`/`?`/`{a,b}`）、剪枝隐藏/敏感/`dist` 构建目录与软链、`dir: ""` 归一化 |
| `grep` | `read_only` | `true` | 字面/正则、大小写、`path`/`glob` 过滤、剪枝 `dist`、`path: ""` 归一化、`path:line: content` + 脱敏 |
| `write_file` | `write` | `false` | 自动建父目录、**祖先真实路径校验封堵软链目录逃逸写入**、禁写敏感文件 |
| `edit_file` | `write` | `false` | **4 级渐进容错匹配**（精确→CRLF/LF→裁首尾空行→逐行缩进对齐）+ **唯一性底线** |
| `bash` | `exec` | 按命令动态白名单（默认 `false`） | 绑定工作区 `cwd`、独立进程组超时/取消强杀、剥离敏感环境变量、128 KiB 流缓冲上限 |
| `middleware-bash-safety` | 中间件 | — | 挂载至 `ToolRegistry.useMiddleware()`，在派生进程前短路拦截 `sudo`/`rm -rf /`/远程管道执行/`.env` 读取等 |

## 3. 双模式安全边界

- **默认 `read-only` 模式**（`harnevo` / `harnevo chat` / `harnevo run`）：仅挂载 `read_file` / `glob` / `grep`，零磁盘写入与命令执行副作用。
- **显式 `coding` 模式**（`harnevo --mode coding` / `harnevo run --mode coding "..."`）：挂载全部黄金 6 原语 + 高危拦截中间件，并在 Web 顶栏与终端横幅醒目标注 `Mode: CODING` 与完整工具列表。

## 4. 踩坑与反模式

- **尚不存在新文件的符号链接目录逃逸**：若目标文件未创建，`realpath(target)` 会 `ENOENT`，跳过检查会导致 `symlink_dir/new.txt` 越界写宿主机。解法：`resolveWritableWorkspacePath` 沿父目录逐级向上找到最近已存在祖先做 `realpath` 校验，建目录后再复核一次。
- **子进程环境变量凭证过滤过窄**：只写 `ACCESS_TOKEN` 会漏掉 `MY_APP_TOKEN` 等通用自定义令牌；统一收口为匹配 `API_KEY` / `TOKEN` / `SECRET` / `PASSWORD` / `CREDENTIAL` 及 `HARNEVO_*_BASE_URL` 并单测守卫。
- **超时命令不能误报成功或普通失败**：命令被超时强杀后可能已产生部分副作用，按 `AGENTS.md` §5 显式返回 `status: 'unknown'` + `command_timeout`。
- **实测白盒轨迹定位 Token 爆炸（2026-12-24 真实排障）**：用户提问“目录下有哪些文件”在旧只读模式下耗尽 `20,000` Token 触发 `budget_exceeded`。轨迹显示：① `glob("**/*")` 200 行中有 183 行全是 `dist/` 编译产物（6.8 KB），留在上下文中被后续 5 步反复计费；② `glob("*")` 不返回目录名导致模型盲猜顶层文件夹；③ `tsc` 未清理旧 `dist/plugins/tools-readonly/` 误导模型；④ `dir: ""` 被参数校验打回。已通过新增 `list_dir`、搜索剪枝 `dist/build/coverage`、空串归一化为 `.` 及 `build` 前清旧 `dist/` 彻底根治。

## 5. 验证结果与未决问题

- `corepack pnpm@8.15.9 typecheck`、`test`（14 文件 78 条全绿）、`build` 全部通过；端到端隔离测试已跑通 `glob → read_file → edit_file → 高危 bash 拦截 → 合法 node 验证 bash → 最终回答`。
- 未决后续：阶段 2 下一步可按需补充只读批量并行调度器、交互式人工审批（HITL）中间件与大文件临时落盘 Offload。
