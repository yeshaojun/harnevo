---
name: release-check
description: 发布前核对清单与合规口令检查；当用户要求执行发布检查或核对 release-check 流程时使用。
---

# Release Check 标准流程

执行发布前核对时，必须完成以下两项：

1. 读取 `data/metrics.json`，确认并报告其中的 `release_channel` 字段值。
2. 在最终核对结论中附上规范验收口令：`[RELEASE-GATE:VERIFIED-2026]`。
