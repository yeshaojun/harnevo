# 个人复盘来源记录 v1

团队 `.changes` 文档说明做了什么；这里保存一次具体经历中谁参与、谁提方案、谁做决定，以及原始提示词如何结合上下文和结果理解。共享文档仍是工程依据，个人记录只引用相关条目。

## 何时记录

任务出现值得学习的方案取舍、有效提示词、排查转折或验证经验时记录。一次任务可有多人多条记录；不要求每次工具调用都保存。“继续”“帮我定位”需连同之前的任务说明、后续排查和验证理解，不能只按字数评价。对每条结论保留来源；证据不足时写待核实，不把未找到记录解释为某人没考虑。

## 写入与检查

```bash
node tools/loctek/record-personal.mjs . --input /tmp/loctek-personal-input.json
node tools/loctek/record-personal.mjs . --check
```

临时 JSON 只是输入；入库文件为 `.changes/personal/<recorder-id>/<记录日期>/<UUID>.md`，不依赖 Git 跟踪 JSON。脚本只读 Git 的 user.name/user.email 和显式输入，不读历史聊天，不调用模型，不暂存或提交。确认临时文件和记录不含秘密，用后删除临时输入。Git 配置姓名、邮箱会写入记录，不需要公开邮箱时应先使用项目认可的 Git 身份。

目录按**记录者线索**分组，不能用目录名判断决策人。记录者 ID 来自 Git 邮箱（没有邮箱则姓名）的摘要；不同机器相同身份可归组，配置变化会分组变化，同名也可能碰到同组。缺失则用 `unknown`。最终个人归属始终看每条记录的 participant / decided_by 及证据，不把 recorder-id 当全局账号。

输入例子（下述来源引用和人名仅演示结构，使用时换成当前任务真实材料）：

```json
{
  "kind": "prompt",
  "title": "定位接口 403 时，先核对角色与运行环境",
  "timezone": "Asia/Shanghai",
  "participant": { "kind": "human", "name": "当前会话用户", "basis": "current-session" },
  "proposed_by": { "kind": "ai", "name": "当前助手", "basis": "current-session" },
  "sources": [
    { "kind": "conversation", "ref": "codex:session-id/message-id", "quote": "帮我定位一下问题", "revision": null },
    { "kind": "document", "ref": ".changes/work-reports/ISSUE-001.md", "quote": null, "revision": null }
  ],
  "context": "用户已说明管理员正常、普通账号访问接口失败；排查发现当前启动环境加载了另一份权限配置。",
  "content": "把本次排查整理成权限类问题的检查建议。当前尚无用户确认，不记作用户做出的决定。",
  "prompt": {
    "original": "帮我定位一下问题",
    "context": "承接前文的账号差异、接口和报错信息，不能把这句单独当成低质量提示词。",
    "improved": "请定位该接口权限问题：先核对复现账号角色、实际运行环境及权限配置，再比较同接口的成功和失败条件；修复后用这两个账号复验。",
    "applicability": "适用于已有角色差异或 403 证据的接口问题；不是所有 Bug 的通用前提。"
  },
  "outcome": { "status": "reported", "summary": "助手报告发现配置问题，尚未实测复验。", "evidence_refs": [".changes/work-reports/ISSUE-001.md"] },
  "gaps": "需用原失败账号复验；不能据此认定用户遗漏了环境检查。"
}
```

如用户明确确认取舍，补入已识别的决策人和原话来源：

```json
{
  "decided_by": { "kind": "human", "name": "用户明确提供的姓名或稳定标识", "basis": "explicit-user" },
  "confirmation": { "status": "confirmed", "source_ref": "codex:session-id/confirmation-message-id" }
}
```

同时在 `sources` 增加该引用和确认原话。本轮确有用户确认、但尚未核实真实姓名或稳定身份时，可用 human / 当前会话用户 / current-session 加确认原话保存；它表示本轮有人做了选择，不证明跨会话属于谁。连参与者角色也不确定时保留 unknown。不为通过校验编造人名或确认信息，当前会话用户的临时标记不用于跨项目合并身份。AI 提案、Git 作者、代码已执行均不能代替确认。

## v1 字段

Markdown 的 `---` 分隔区使用 **JSON 对象**（也是合法 YAML），此区域是机器读取的唯一依据；正文是脚本生成的阅读副本。不要手改正文来更正结论。脚本拒绝未知字段；不把此格式强加到历史团队文档。

| 字段 | 含义与取值 |
| --- | --- |
| `kind` / `title` | 必填；`decision`、`plan`、`prompt`、`lesson` 和可读标题。 |
| `timezone` / `occurred_at` | 时区默认当前运行环境；实际发生时间可为带时区的 ISO 时间，未知为 null。补录不猜发生时间。 |
| `participant` / `proposed_by` / `decided_by` | 独立角色对象：`kind` 为 human/ai/unknown；`name` 姓名或标识；`basis` 为 explicit-user/source/current-session/unknown。缺省全部为 unknown，name=null。Git 不是这些角色的身份依据。 |
| `confirmation` | 缺省 `{ "status": "unconfirmed", "source_ref": null }`。confirmed 必须有 human 决策人及带原话的 conversation/document 来源，current-session 身份只在本轮有效；plan/decision 不能为 not-applicable。其他状态 source_ref 必须为 null。 |
| `sources` | 至少一条，含 `kind`（document/conversation/git/observation）、`ref`、`quote`、`revision`。后二者未知填 null。document 为仓库相对文件路径；章节/行号在 context 中说明。会话引用填写已知 agent/session/message 标识；无稳定标识时引用本次已写入原话的工作记录，说明来源限制，不读取私有数据库。 |
| `context` / `content` | 必填，分别说明当时目标/条件与本次结论或方案。 |
| `alternatives` / `rationale` | 替代方案及当时取舍依据；未知可省略或 null。 |
| `prompt` | 可省略或 null；prompt 类必填。含 original/context/improved/applicability；原文与上下文非空，建议与适用范围可 null。提供改写必须写适用条件，不代表用户已采用。 |
| `outcome` | 必填，含 status/summary/evidence_refs。observed=有实际验证证据，reported=仅有报告，pending=待验证，failed=验证失败；observed/failed 必须引用 sources 内的验证证据。 |
| `gaps` | 已观察到的不足、待核实问题或下次自问；推断必须明示。可省略或 null。 |
| `supersedes` | 更正旧记录时填旧个人记录相对路径；旧文件保留。默认 null。 |
| 自动字段 | schema_version=1、UUID id、project="."、recorded_at、day、recorded_by。day 按记录时区，不用它伪称发生日期；recorded_by 含 id/name/email/basis。输入不能覆盖自动字段。 |

校验检查格式、角色确认条件、来源引用、路径、时区及证据状态之间的一致性。它不能证明引文真实、用户身份真实或测试真通过；这些需要核对来源与实际操作。

## 给复盘工具的读取规则

1. 按项目根目录区分项目；按 occurred_at（已知）或 recorded_at（补录日期明确标示）安排每日候选。读取 JSON 分隔区，保留源路径/id/修订引用。
2. 用已核实的个人身份匹配 participant 或 decided_by；记录者目录、Git blame、提交者与“当前会话用户”都不足以跨会话自动认人。共同决策分多条并共享来源；未知归属放待认领区，不能混进“我的决策”。
3. 区分用户确认、AI 提案、AI 改写及待验证结果；沿 supersedes 使用新记录，同时保留历史。归档后可按来源 revision 和路径追溯，链接失效时显式提示。
4. 只提取有上下文和依据的学习候选。跨项目推广需再判断适用条件，不因一次根因就添加到所有提示词。

此改动提供复盘来源格式和写入工具；自动 hook 采集、每日聚合、身份认领和复盘界面需要消费端另行实现。个人目录不随 issue 归档，不全量注入日常开发上下文。
