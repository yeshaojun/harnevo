# 贡献指南

Harnevo 处于起步阶段，欢迎以讨论、文档、实现和实验记录参与。

## 提出改动

说明要解决的问题、预期行为和验证方法。较大的架构改动先明确最小验证范围。

## 开发约定

开发前阅读 [AGENTS.md](AGENTS.md)，遵守其中的核心规范与 Loctek 规则。文档分工和长期规范的维护方式见 [ADR-001](.changes/adr/ADR-001-project-memory.md)。

- 文档变更检查本地链接、内容一致性和已有规则的保留情况。
- 涉及模型服务时说明所需配置和真实模型验证的成本。
- 引入外部代码时保留来源与许可证要求。

## 当前开发状态

已确定采用 TypeScript + Cordis 技术栈并落地 Slice 0 工程脚手架与双模式 CLI 壳子（尚未实现核心 Main Loop、工具与模型适配）。常用本地验证命令（Node >= 22 + pnpm）：

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm dev -- run "ping"
```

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
