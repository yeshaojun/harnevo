# Session Note: 更新 Loctek skills 并重新初始化

## 决策背景

用户提供 `https://github.com/yeshaojun/skills` 并明确要求：“帮我更新一下skill, 并重新init一下”。当前全局安装锁中，该来源有 11 个 Loctek skills；本项目已初始化，但缺少新版知识/进度工具。本记录中的用户指当前会话用户，真实身份未知。

## 用户决策

- 已确认：更新指定仓库的已安装 skill，并在当前 Harnevo 工作区重新初始化。
- AI 补全的实施默认：仅同步安装锁中属于 `yeshaojun/skills` 的 11 项，不安装无关 skills；更新固定到本次读取的上游提交 `453b57568c41dcf35192135c73912a2d4406eeea`。
- 保留所有既有项目规则、开发改动、模型配置与过程记录；不由本次初始化推定网页方案已确认，不提交、推送或安装 Git hook。

## 实现方式

先用 skill-installer 下载固定版本到临时目录，比较本地内容后备份旧 skill 和安装锁，再替换有变更的 skill，并更新锁中的来源树哈希。7 项有文件变化：archive、commit、init、merge、test、test-review、work；issue、test-case、test-req、test-run 内容已一致。

读取新版本 `loctek-init/SKILL.md` 和脚本后再运行初始化。保留旧文件，仅补缺失工具和文档，并追加缺失的独立规则标记。旧 `.changes/init-report.md` 不覆盖；本次命令报告单独保存。具体备份位置与验证结果在执行后补充。

## 替代方案（已排除）

- 对所有来源执行全局 update：会影响本次未指定的 skills，范围过大。
- 删除 `.changes` 后全新 init：会丢失语义记录，禁止采用。
- 直接覆盖所有项目工具/配置：会丢失本项目已修正的中文 intent 标题匹配和定制规则；重新初始化按上游补缺策略处理。
- 改写目标文档为 AI 推测的新计划：不在本次升级范围，沿用初始化模板并明确其待维护状态。

## 已知限制

重新初始化不是全部旧文件的自动迁移。已存在的脚本、配置、workflow 与 hook 模板如被跳过，需要按报告逐项判断后续合并；不能声称均已升级到上游。默认人类文档与现有 docs/notes 不同：前者汇总目标/进度/决策，后者继续保存技术学习与实战笔记。

## 影响面

全局 Loctek skills 和来源锁；项目协作规则入口、缺失的 tools/loctek 工具及 docs/project 文档。Harness 模型调用、Loop 和网页设计保持原状态。

## 回滚计划

全局 skill 可由本次备份恢复；项目只移除本次新增文件，并从初始化前备份恢复本次追加的规则段，保留先前未提交工作。不得使用 git reset/clean 或清空 .changes。

## 执行结果与权限尾项

- 7 项全局 skill 更新，另 4 项原内容已最新；全部 11 项与固定上游下载逐文件校验一致。旧版本及项目规则备份：`/Volumes/MySSD/.codex/skill-backups/yeshaojun-skills-20261223T101850Z/`。
- 最初备份尝试因 `.agents` 属于 root 失败，后续命令误提前运行本地旧 init。已仅撤回该次新增的 7 个文件/目录内容和 4 个追加段，保留此前工作；随后完成备份、更新全局 skill，并用最新版重新初始化。该顺序问题属于助手执行失误，不归因于用户。
- 新增 `record-knowledge`、`match-checks`、`sync-docs` 三个项目脚本与 `docs/project/` 四份生成文档；4 个入口仅追加 `Loctek Knowledge & Progress v1`。最新初始化原始报告：`.changes/reinit-report-2026-12-23.md`，首次报告保持不变。
- 初始化前 114 个已有文件逐一核对：只有 `AGENTS.md`、`CLAUDE.md`、`.cursor/rules/loctek.mdc`、`.changes/README.md` 变动，且字节级确认均为原内容后追加同一上游规则。其后另外主动补充了 CONTRIBUTING 与本记录，便于使用与追溯。
- `/Users/andy/.agents` 及 `.skill-lock.json` 由 root 持有；`sudo -n true` 明确需要交互密码。skill 目录可写，实际内容已完成更新；来源锁尚未写回。拟更新的锁保存为备份目录中的 `skill-lock.pending.json`，不可把它误报为已安装的锁。
- 已向用户请求在终端修复这两个路径的属主；收到后需重新读取当前锁并只合并本次来源的 11 项哈希/更新时间，避免覆盖其他来源的并发更新。

## 检查与保留项

- 权限检查、intent 检查、9 条个人记录校验、10 个项目 mjs 语法检查、文档同步检查均通过。
- acceptance 检查 0 条；结构化知识检查 0 条；暂存匹配路径 0 条。这些结果只证明工具可执行，不代表功能验收或现有 ADR 内容已经校验。
- 旧 ADR 未进入自动决策录；提交前核对实现后更正原因：汇总器按可识别的问题/方案标题提取，而现有 ADR 使用“背景/决策”等旧标题；不是强制要求 frontmatter。结构化知识校验器才按 frontmatter type 选择记录。已在 `docs/project/README.md` 说明兼容边界。GOALS 保留通用模板，不伪称用户确认了新目标。
- 既有配置、workflow、PR 模板、CODEOWNERS、项目工具与 hook 模板均保留；现有 workflow 已有个人记录检查，尚未追加知识/文档同步检查。新 skill 的检查能力与项目旧脚本版本并不等价。
- 已完成 main 归档 dry-run；输出包含此前 Loop 等活跃工作，故未执行实际归档。未提交、推送、安装 hook 或改动远端分支保护。产品源代码与模型配置未变，本轮未调用真实模型。
- 重复执行最新版 init：Created 为 None，123 个已有文件哈希不变；证明此次补装幂等。文档相对链接与 `git diff --check` 通过。上述个人记录校验之后新增了一条助手学习记录，最终检查以最新数量为准。
- 与新版模板不同、但按原样保留的旧项目脚本为 `validate-intent.mjs`、`collect-context.mjs`、`archive.mjs`、`install-git-hooks.mjs`；其余已存在脚本与上游内容一致。旧配置不补写新字段，工具使用默认值；后续按实际需求合并，不能直接覆盖。
