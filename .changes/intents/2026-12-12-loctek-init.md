# 初始化 Harnevo 的 Loctek 协作流程

## 为什么改

用户在当前项目明确调用 loctek-init，需要补齐任务、实施、验证和提交的协作记录基础。

## 改了什么

运行技能初始化脚本，新增记录目录、校验工具、PR 与 CI 模板，追加跨工具协作规则；将配置项目名设为 harnevo，并同步状态、路线图和使用说明。

初始化检查发现生成的 intent 校验器使用 `\b` 匹配中文标题，导致合规记录误报缺失；改用完整标题行匹配。

## 涉及文件

`.changes/`、`tools/loctek/`、`.github/`、`.cursor/rules/loctek.mdc`、`AGENTS.md`、`CLAUDE.md`、`CODEOWNERS`、`.gitmessage`、`README.md`、`CONTRIBUTING.md`、`docs/ROADMAP.md`。

## 必须保留的行为

保留既有项目说明与协作规则；Harness 运行时仍未实现、技术栈仍未确定。保留已有未提交文件，不自动提交或推送；Git hook 安装作为独立步骤。

## 验证方式

运行权限、intent、acceptance、个人记录检查，检查脚本语法，并执行归档 dry-run。结果记录在 `.changes/session-notes/2026-12-12-loctek-init.md`。

## 风险点

CODEOWNERS 使用示例团队，需由维护者配置；本地检查不能代替远端 GitHub Actions、分支保护和实际 hook 执行验证。
