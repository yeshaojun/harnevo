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

已实现 TypeScript + Cordis 最小只读 Loop 和双模式 CLI；已验证真实模型工具闭环。常用本地验证命令（Node >= 22，pnpm 8 与当前 lockfile v6 兼容）：

```bash
corepack pnpm@8.15.9 install --frozen-lockfile --ignore-scripts
corepack pnpm@8.15.9 typecheck
corepack pnpm@8.15.9 test
corepack pnpm@8.15.9 build
corepack pnpm@8.15.9 dev -- run "请读取 README.md，说明项目目标。"
```

## 本地模型配置

在仓库根目录的 `.env` 填写以下三项：

```dotenv
HARNEVO_MODEL_BASE_URL=
HARNEVO_MODEL_API_KEY=
HARNEVO_MODEL_NAME=
```

地址使用服务商提供的 API 根地址，保留需要的 `/v1`，不要追加 `/chat/completions`。

另需设置 `HARNEVO_MODEL_PROTOCOL=openai-chat-completions`；`HARNEVO_MODEL_THINKING=enabled` 启用原生思考，`disabled` 在当前网关省略 effort，未设置则使用模型默认。`HARNEVO_MODEL_REASONING_EFFORT=high` 配置开启时发送的 effort（默认 high）。目前适配的是已验证的网关语义，不将此映射推广至所有兼容服务。

2026-12-23 对当前网关的独立验证已确认开启原生思考需要 `reasoning_effort=high`，本地追加 `HARNEVO_MODEL_REASONING_EFFORT=high` 记录该映射。该网关在传 `none` 时仍返回推理；省略 effort 字段的对照不返回推理。完整用量与边界见 [接口验证报告](.changes/test-reports/2026-12-23-model-connectivity.md)，不能将此映射泛化至所有 OpenAI 兼容服务。

CLI 已自动读取工作区 `.env`（进程环境覆盖文件），并接入只读问答 Recipe。无需额外传 `--env-file`；缺少配置时明确报错。每次输入独立运行，不自动保留前一个问题的消息。

| 配置 | Recipe 默认 | 含义 |
| --- | ---: | --- |
| HARNEVO_MAX_STEPS | 8 | 模型调用尝试次数，最后一次仍可正常回答 |
| HARNEVO_MAX_DURATION_MS | 120000 | 全部阶段的运行等待上限 |
| HARNEVO_MODEL_TIMEOUT_MS | 60000 | 单次模型请求等待上限 |
| HARNEVO_TOOL_TIMEOUT_MS | 5000 | 单次工具等待上限 |
| HARNEVO_MODEL_MAX_OUTPUT_TOKENS | 4096 | 单次输出上限，包含接口计入输出的推理用量 |
| HARNEVO_MAX_TOTAL_TOKENS | 20000 | 基于实际 usage 的累计上限，非精确费用封顶 |
| HARNEVO_TOOL_MAX_OUTPUT_BYTES | 16384 | 工具回传文本 UTF-8 字节上限 |

所有数值须为正整数；覆盖默认值不需要改内核。工具只接受工作区相对路径，拒绝隐藏目录、工作区外、凭证文件、日志和运行产物，原始读取最多 64 KiB。模型上下文超过 128 KiB 或编码请求超过 256 KiB 时明确失败，不自动压缩。

CLI 显示保存路径，脱敏轨迹写入 `runs/<timestamp>-<roundId>.jsonl`（格式版本 1）。仅供查看，不从日志自动续跑；缺少结束事件视为中断/结果待核实。已知凭证、私有连接标识、推理与续接状态在日志中脱敏，不能据此逐字重放请求；读取普通仓库文件仍会将其内容发送给所配置模型。不要提交 `.env` 或本地轨迹。

真实检查使用工作区中已授权文件，可能产生模型费用；日常测试使用临时文件与显式 HTTP 替身，不会读取本机 `.env` 或消耗模型用量。完整闭环证据见 [验收报告](.changes/test-reports/2026-12-23-minimal-loop.md)。

## Loctek 协作记录

任务与关键决策记录在 `.changes/`，目录说明见 [.changes/README.md](.changes/README.md)。提交前准备 `.changes/intents/` 下的意图记录；PR 使用仓库模板，说明原因、变更、必须保留的行为、验证与风险。

协作工具使用 Node.js（CI 使用 Node.js 20），在项目根目录执行：

```bash
node tools/loctek/check-permissions.mjs
node tools/loctek/validate-intent.mjs
node tools/loctek/validate-acceptance.mjs
node tools/loctek/record-personal.mjs . --check
node tools/loctek/record-knowledge.mjs . --check
node tools/loctek/match-checks.mjs . --staged
node tools/loctek/sync-docs.mjs . --check
node tools/loctek/archive.mjs . --issue ISSUE-001 --dry-run
```

验收记录检查只检查已声明验收模式且标为完成的 issue；没有此类记录时检查数为 0。归档命令中的 issue ID 应替换为实际任务；先预览再归档。

新版目标、进度与知识汇总见 [docs/project](docs/project/README.md)。初始化保留旧脚本和配置；现有 ADR 尚未迁移为新版结构化知识，因此知识检查数为 0 不表示 ADR 已被校验。`match-checks --staged` 只检查暂存路径，未暂存时不会命中本地改动。新增记录后运行 `node tools/loctek/sync-docs.mjs .` 更新汇总。

本地 Git hook 尚未安装。如需启用提交检查，可运行 `node tools/loctek/install-git-hooks.mjs`。`CODEOWNERS` 中的示例团队需替换为实际维护者。仓库管理员还需配置主干保护：PR 必须通过 CI，禁止直接推送主干。新增 workflow 尚需在远端 PR 中验证。

贡献内容按项目 MIT 许可证提供。
