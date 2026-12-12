# 贡献指南

Harnevo 处于起步阶段，欢迎以讨论、文档、实现和实验记录参与。

## 提出改动

说明要解决的问题、预期行为和验证方法。较大的架构改动先明确最小验证范围。

## 开发约定

- 保持改动聚焦，优先让核心执行路径容易理解。
- 不把尚未实现的能力写成已支持功能。
- 修复和功能变更提供与风险相称的验证；文档变更检查链接和内容一致性。
- 涉及模型服务时说明需要的配置，不提交密钥、私有数据或原始敏感日志。
- 引入外部代码时保留来源与许可证要求。
- 架构实验按 `experiments/README.md` 记录基线与结论。

## 当前开发状态

Harness 尚未选择技术栈，当前没有 Harness 安装、运行或测试命令。引入首批运行时代码时，应同步补充这些说明。

## Loctek 协作记录

任务与关键决策记录在 `.changes/`，目录说明见 [.changes/README.md](.changes/README.md)。提交前准备 `.changes/intents/` 下的意图记录；PR 使用仓库模板，说明原因、变更、必须保留的行为、验证与风险。

协作工具使用 Node.js（CI 使用 Node.js 20），在项目根目录执行：

```bash
node tools/loctek/check-permissions.mjs
node tools/loctek/validate-intent.mjs
node tools/loctek/validate-acceptance.mjs
node tools/loctek/record-personal.mjs . --check
node tools/loctek/archive.mjs . --issue ISSUE-001 --dry-run
```

验收记录检查只检查已声明验收模式且标为完成的 issue；没有此类记录时检查数为 0。归档命令中的 issue ID 应替换为实际任务；先预览再归档。

本地 Git hook 尚未安装。如需启用提交检查，可运行 `node tools/loctek/install-git-hooks.mjs`。`CODEOWNERS` 中的示例团队需替换为实际维护者。仓库管理员还需配置主干保护：PR 必须通过 CI，禁止直接推送主干。新增 workflow 尚需在远端 PR 中验证。

贡献内容按项目 MIT 许可证提供。
