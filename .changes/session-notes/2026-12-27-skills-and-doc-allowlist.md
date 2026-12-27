# Session Note: 项目隐藏文档受控放行与 Skills 渐进式披露（微设计卡 #014）

## 决策背景
在实测轨迹 `#87b72cd4`（指令：`使用loctek-commit技能提交项目`）中暴露出两项关键能力缺口：
1. `workspace-guard` 一刀切拦截所有 `.` 开头的隐藏目录/文件，导致 `read_file`/`write_file`/`edit_file`/`list_dir` 访问 `.changes/` 与 `.cursor/rules/` 时返回 `path_denied`，逼迫模型改用 `bash` 反复 `cat`/`sed`；
2. Harnevo 尚未实现 Skills 发现与按需加载机制，模型无法感知本机 `~/.agents/skills/` 或项目级目录下的标准 `SKILL.md` 技能说明，只能在仓库里盲搜 13 步耗尽预算。

## 用户决策
- 批准 **微设计卡 #014**（2026-12-27 用户确认全部 3 项推荐旋钮）：
  1. **K2 Skills 默认发现来源**：项目级（`.harnevo/skills`、`.agents/skills`、`.claude/skills`）+ 本机用户级（`~/.harnevo/skills`、`~/.agents/skills`、`~/.claude/skills`），项目级同名覆盖用户级，同时支持 `HARNEVO_SKILLS_DIRS` 环境变量扩展，并自动忽略 `.` 开头的隐藏备份子目录（如 `.loctek-*-backup-*`）。
  2. **K1 隐藏治理/配置文档放行策略**：显式路径放行非敏感治理与配置白名单（`.changes`、`.github`、`.cursor`、`.claude`、`.agents`、`.harnevo`、`.gitignore`、`.editorconfig`、`.prettierrc*`、`.eslintrc*`、`.nvmrc`、`.node-version` 等），读写均完整受四档权限管控；全库 `glob`/`grep` 默认遍历仍跳过隐藏目录避免上下文噪声；`.git`、`.env*`、`.npmrc`/`.pypirc`/`.netrc`、`runs`、`node_modules`、密钥/凭证文件与符号链接逃逸永远硬拦截。
  3. **推进方式**：连续完成 K1 → K2、全量回归测试并重启本地工作台验证。

## 实现方式
- **K1 双层路径守卫（`src/plugins/tool-registry/workspace-guard.ts`）**：
  - 将原先一刀切的 `isBlockedDirectoryName` 拆分为语义清晰的职责：
    - `isPermittedWorkspacePath`：先执行不可关闭硬黑名单（`.git`、`.env*`、`.npmrc`/`.pypirc`/`.netrc`、`node_modules`、`runs`、`logs`、`work`、密钥凭证模式），再允许显式白名单内的非敏感隐藏目录/文件通行，其余未知隐藏文件/目录仍按 Fail-Closed 拒绝；
    - `isBlockedDirectoryName`（供 `glob`/`grep` 默认递归遍历剪枝使用）：保持默认跳过所有 `.` 开头隐藏目录，保证全仓库扫描不被 `.changes/archive/` 刷屏，同时显式指定 `dir: ".changes"` 等白名单目录时可正常进入列举与检索。
- **K2 Skills 渐进式披露插件（`src/plugins/skills/`）**：
  - `loader.ts`：扫描项目级与用户级目录，跳过隐藏子目录，轻量解析 `SKILL.md` 的 YAML frontmatter（`name`、`description`），按项目 > 用户优先级去重并按名称字典序稳定排序（保护 KV Prompt Cache）；
  - `read-skill-tool.ts`：注册 `read_skill` 只读并发安全工具（`sideEffect: 'read_only'`, `idempotent: true`），支持按 `name` 分页读取 `SKILL.md` 完整正文、列出同目录附属文件，以及通过可选 `file` 参数只读查阅 Skill 目录内相对文本资料（严格 `realpath` 校验防越界、防读敏感凭证）；
  - `index.ts`：提供 `discoverSkills()`、`formatSkillsPromptSection()` 与 `createSkillsPlugin()`（仅在发现至少 1 个 Skill 时注册 `read_skill` 或始终可用，对未知 Skill 返回可用清单提示）。
- **统一运行时、CLI 与 Web 接入**：
  - `src/recipes/unified/index.ts`：启动时发现可用 Skills（测试环境可传 `skills: false` 或自定义目录列表避免依赖宿主机 `~/.agents/skills`），将静态 `<available_skills>` 索引注入 System Prompt，并挂载 `createSkillsPlugin`；对外暴露只读脱敏 `skills` 元数据（`name`/`description`/`source`，不含宿主机绝对路径）；
  - `src/cli/runner.ts`：启动横幅展示已加载 Skill 数量，REPL 新增 `/skills` 命令查看可用技能；
  - `src/web/`：`/api/state` 暴露脱敏 `skills` 摘要，顶栏展示已加载技能徽章（悬停显示技能名列表）。

## 替代方案（已排除）
- **放开全部隐藏目录（取消 `.` 拦截）**：存在泄露 `.env`、`.aws`、`.ssh`、`.npmrc`、`.git` 对象等严重安全风险，不可采纳。
- **将全部 `SKILL.md` 全文直接拼进 System Prompt**：本机有 30+ 个 Skill，全量塞入会消耗数万 Token 严重拖慢推理与击穿预算；改为 L1 轻量索引 + L2/L3 `read_skill` 按需加载。
- **扫描隐藏备份子目录（如 `.loctek-commit-backup-*`）**：会导致旧版备份与正式版同名冲突或误导模型；统一跳过 `.` 开头子目录。

## 已知限制
- 运行时启动时一次性扫描 Skills 索引并冻结以保护 KV Prompt Cache；新增或修改本机 Skill 后需重启工作台生效。
- `read_skill` 仅支持读取文本型附属资料（UTF-8，二进制文件拒绝），不直接执行 Skill 脚本（脚本执行仍由模型按权限规范经 `bash` 发起并走审批门禁）。

## 影响面
- 新增：`src/plugins/skills/`。
- 修改：`src/plugins/tool-registry/workspace-guard.ts`、`src/plugins/tool-list-dir/list-dir.ts`、`src/recipes/unified/`、`src/cli/runner.ts`、`src/web/`。
- 保留：`.env` / `.git` / `runs` / 密钥文件 / 符号链接逃逸全部硬拦截底线；`recipes/read-only` 与 `CHK-001` 零回归。

## 回滚计划
`createUnifiedRuntime` 支持 `skills: false` 一键关闭 Skills 插件；还原 `workspace-guard.ts` 白名单即可恢复旧路径策略。
