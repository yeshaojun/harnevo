# Session Note: 核心工具集（黄金 6 原语与双模式边界）

## 决策背景

Tool Registry 动态注册与路由层落地后，用户希望补齐顶级 Agent Harness 的核心工具原语（如 `read`、`write`、`edit` 等），并询问成熟 Harness 的标准核心工具组合。在对比极简 4 原语（`read/write/edit/bash`）与黄金 6 原语（`read/write/edit/bash + glob/grep`）后，给出微设计卡 #005。

## 用户决策

- 2026-12-23 22:58 用户回复“按你推荐的走”，明确确认 **1A + 2A + 3A**：
  - **1A（黄金 6 原语）**：升级 `tool-read-file`（支持 `offset`/`limit` 行号分页与行号前缀），新增独立插件 `tool-glob`、`tool-grep`、`tool-write-file`、`tool-edit-file`（4 级渐进容错匹配 + 唯一性底线）、`tool-bash`（进程组超时强杀 + 环境变量过滤），全部通过 `ToolRegistry` 动态挂载。
  - **2A（双模式显式切换，守住默认只读安全）**：保留 `recipes/read-only` 默认只读模式（仅挂只读探索工具 `read_file` / `glob` / `grep`）；新增 `recipes/coding` 挂载全部 6 工具与高危拦截中间件，通过 CLI/Web 显式参数切换，绝不静默放开写/执行权限。
  - **3A（两步切片交付）**：
    - **切片 1**：共享工作区路径守卫 + 升级 `tool-read-file` + `tool-glob` + `tool-grep` + `tool-write-file` + `tool-edit-file`（4 级容错），并将 `glob`/`grep` 接入 `recipes/read-only`；
    - **切片 2**：`tool-bash` + 高危拦截中间件 + `recipes/coding` + CLI/Web 模式切换。

## 实现方式（切片 1）

1. **共享工作区路径安全守卫**（`src/plugins/tool-registry/workspace-guard.ts`，经 `tool-registry/index.ts` 统一暴露）：
   - 统一封装词法校验 + `realpath` 符号链接防逃逸校验（读模式要求目标已存在；写模式对尚不存在的新路径沿父目录向上追溯最近已存在祖先做 `realpath` 校验，封堵通过符号链接目录越界写入）。
   - 统一拦截绝对路径、`..` 越界、隐藏目录/文件（如 `.git`/`.env`）、`node_modules`/`runs`/`logs`/`work` 以及常见凭证/密钥文件。
2. **只读探索三件套**（全为 `sideEffect: 'read_only'`、`idempotent: true`、`isConcurrencySafe: () => true`）：
   - `tool-read-file`：升级支持可选 `offset`（1-based 起始行）与 `limit`（最大返回行数），输出带行号格式与分页续读提示；保持 64 KiB 原始读取与二进制拦截。
   - `tool-glob`：零外部依赖递归遍历与通配符匹配（支持 `*`、`**`、`?`），自动跳过忽略/敏感目录，有界结果上限。
   - `tool-grep`：零外部依赖工作区内容检索（支持字面与正则、大小写开关、路径/glob 过滤、单文件与总命中数上限、跳过二进制文件），输出 `path:line: content`。
3. **文件变更双原语**（`sideEffect: 'write'`，均经路径守卫与参数校验）：
   - `tool-write-file`：受控创建或整文件覆写，自动创建父目录（先过祖先真实路径校验），返回明确字节数与行数确认。
   - `tool-edit-file`：实现 4 级渐进容错匹配（L1 精确 → L2 LF/CRLF 归一化 → L3 裁首尾空行 → L4 逐行去首尾空白容错缩进）+ 唯一性铁律（命中 `> 1` 且未传 `replaceAll: true` 时明确报 `multiple_matches` 拒绝盲改），保留原文件换行风格并返回精简上下文字段预览。

## 替代方案（已排除）

- 仅做 4 原语不拆 `glob`/`grep`：会使只读搜索耦合进高危 `bash`，不利于后续权限分层与只读并发提速。
- 默认直接放开写/执行工具：违反默认安全最小权限原则，容易在普通问答时产生意外磁盘副作用。
- 为每个文件工具各写一套路径校验：容易在符号链接或敏感路径过滤上产生漂移漏洞，故统一收口到 `tool-registry` 公开安全原语。

## 已知限制（切片 1 + 切片 2 边界）

- `middleware-bash-safety` 是第一层正则高危拦截，不等价于 OS 级容器沙箱；交互式人工审批 UI（HITL）与只读多工具并行执行器留待下一阶段按需叠加。
- `read_file` 仍保留 64 KiB 原始读取上限；大文件/大命令输出的临时文件 Offload 卸载尚未实现。

## 回滚计划

按 git commit 回退即可恢复仅含 `read_file` 的 `ToolRegistry` 基线；不影响内核、已有 `.env` 与 `runs/*.jsonl`。

## 全量验证结果（切片 1 + 切片 2）

- `corepack pnpm@8.15.9 typecheck`、`build` 通过。
- `corepack pnpm@8.15.9 test` 全部通过（14 个测试文件，78 条用例全绿），覆盖：
  - `tool-read-file`、`tool-glob`、`tool-grep`、`tool-write-file`、`tool-edit-file`（L1–L4 容错 + 唯一性底线）
  - `tool-bash`（工作区 `cwd` 校验、敏感环境变量剥离、动态并发评估、超时强杀返回 `unknown`、外部取消透传与高危命令拦截中间件）
  - `recipes/coding` 端到端闭环（`glob → read_file → edit_file → 高危 bash 拦截 → 合法 node 验证 bash → 最终回答`）
  - CLI `--mode read-only | coding` 与 Web 工作台模式透出及既有全部测试零回归。
