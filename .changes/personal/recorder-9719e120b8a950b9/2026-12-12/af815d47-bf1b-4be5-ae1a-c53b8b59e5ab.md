---
{
  "kind": "decision",
  "title": "将长期开发规范集中在 AGENTS.md 并保留 Loctek",
  "timezone": "Asia/Shanghai",
  "participant": {
    "kind": "human",
    "name": "当前会话用户",
    "basis": "current-session"
  },
  "proposed_by": {
    "kind": "ai",
    "name": "当前助手",
    "basis": "current-session"
  },
  "decided_by": {
    "kind": "human",
    "name": "当前会话用户",
    "basis": "current-session"
  },
  "confirmation": {
    "status": "confirmed",
    "source_ref": ".changes/session-notes/2026-12-12-core-rules.md"
  },
  "sources": [
    {
      "kind": "document",
      "ref": ".changes/session-notes/2026-12-12-core-rules.md",
      "quote": "帮我把这些核心规范整理进项目的 AGENTS.md，保留已有的 Loctek 规则，去掉重复内容，并同步必要的文档和决策记录。",
      "revision": null
    },
    {
      "kind": "document",
      "ref": ".changes/adr/ADR-001-project-memory.md",
      "quote": null,
      "revision": null
    }
  ],
  "context": "项目从零学习 Harness 并探索架构，后续通过 AI 开发。用户在助手提出核心规范后要求整理进项目。无稳定会话消息 ID，原话已保存在共享记录；真实身份未知。",
  "content": "用户确认整理核心规范、保留 Loctek、去重并同步必要文档的范围。九组规范、跨工具引用入口和实验模板调整是助手执行细节，未逐项取得用户确认。",
  "alternatives": "助手未另建记忆入口或复制各工具完整核心规范，具体理由见 ADR-001。",
  "rationale": "集中维护长期规则并将过程、决策与证据分开放置，减少多份内容漂移和上下文负担。",
  "outcome": {
    "status": "observed",
    "summary": "文档已整理；Loctek 原文保留、本地链接、差异与现有校验通过。尚无后续运行时维护效果证据。",
    "evidence_refs": [
      ".changes/session-notes/2026-12-12-core-rules.md",
      ".changes/adr/ADR-001-project-memory.md"
    ]
  },
  "gaps": "该确认只标识本轮用户，不能跨会话推断身份。规范的实际效果需随后续实现和实验重新评估。",
  "occurred_at": null,
  "prompt": null,
  "supersedes": null,
  "schema_version": 1,
  "id": "af815d47-bf1b-4be5-ae1a-c53b8b59e5ab",
  "project": ".",
  "recorded_at": "2026-12-12T14:14:52.755Z",
  "day": "2026-12-12",
  "recorded_by": {
    "id": "recorder-9719e120b8a950b9",
    "name": "yeshaojun",
    "email": "yeshaojun5056@163.com",
    "basis": "git-config"
  }
}
---

# 将长期开发规范集中在 AGENTS.md 并保留 Loctek

记录者：yeshaojun（git-config，不代表决策人）

参与者：当前会话用户（human；current-session）

提出者：当前助手（ai；current-session）

决策人：当前会话用户（human；current-session）；确认状态：confirmed

## 情境

项目从零学习 Harness 并探索架构，后续通过 AI 开发。用户在助手提出核心规范后要求整理进项目。无稳定会话消息 ID，原话已保存在共享记录；真实身份未知。

## 内容

用户确认整理核心规范、保留 Loctek、去重并同步必要文档的范围。九组规范、跨工具引用入口和实验模板调整是助手执行细节，未逐项取得用户确认。

## 取舍与原因

助手未另建记忆入口或复制各工具完整核心规范，具体理由见 ADR-001。

集中维护长期规则并将过程、决策与证据分开放置，减少多份内容漂移和上下文负担。

## 结果

observed：文档已整理；Loctek 原文保留、本地链接、差异与现有校验通过。尚无后续运行时维护效果证据。

## 待核实与复盘问题

该确认只标识本轮用户，不能跨会话推断身份。规范的实际效果需随后续实现和实验重新评估。

## 来源

- document: .changes/session-notes/2026-12-12-core-rules.md

  原话：帮我把这些核心规范整理进项目的 AGENTS.md，保留已有的 Loctek 规则，去掉重复内容，并同步必要的文档和决策记录。
- document: .changes/adr/ADR-001-project-memory.md
