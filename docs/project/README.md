# Loctek 人类文档

本目录由 2026-12-23 的新版 `loctek-init` 补装，与技术笔记和当前架构文档配合使用。

- [GOALS.md](GOALS.md)：目前仍为上游初始化的通用目标模板，尚未映射为 Harnevo 的具体阶段目标。当前产品事实继续核对 [项目定位](../PROJECT.md)、[路线图](../ROADMAP.md) 和活跃工作记录。
- [PROGRESS.md](PROGRESS.md)：按目标聚合可识别的 Issue / intent；没有目标关联的记录显示在“计划外修复与优化”。不以记录数量推定功能已验收或提交已合并。
- [DECISIONS.md](DECISIONS.md)：按可识别的“问题 / 决策方案”等章节提取决策。现有 [ADR 目录](../../.changes/adr/) 使用“背景 / 决策”等旧标题，仍有效但暂未被此汇总收录；空列表不代表项目没有架构决策。结构化知识校验器另按 frontmatter 的 type 字段选择待检查记录。
- [PITFALLS.md](PITFALLS.md)：汇总 `.changes/qa/knowledge/` 中的结构化共性问题。

运行 `node tools/loctek/sync-docs.mjs .` 同步，使用 `--check` 检查是否需要同步。生成文档中仅编辑标明可手动维护的区域；技术解释、学习笔记和实验结论继续进入 [docs/notes](../notes/README.md)，避免重复维护。
