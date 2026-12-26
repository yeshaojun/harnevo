---
type: feature-checkpoint
id: CHK-001
feature: "Web 评测中心菜单与双版本可视化对比"
origin: feature
owner: "unknown"
status: active
created_at: 2026-12-24
updated_at: 2026-12-24
trigger: commit
source: "developer-verified"
paths:
  - "src/eval/**"
  - "src/web/**"
tags:
  - "eval"
  - "web"
baselines: []
---

# [CHK-001] Web 评测中心菜单与双版本可视化对比

## 验收入口与前置条件

- 使用授权测试环境或本地固定测试夹具。

## 检查点明细

1. [API] GET /api/evals、/api/evals/:runId、/api/evals/compare、/api/evals/:runId/trials/:roundId/trace 均保持只读，非法或路径穿越 runId/roundId 返回 404
2. [API] compareEvalRuns 当同 taskId 的任务 version 不一致时必须返回 versionMismatch=true 且 status=version_changed，不误判为改善或退化
3. [UI] 顶部导航菜单显示「对话与轨迹」与「评测中心」切换入口，评测中心包含单次 KPI/逐题 Grader 详情与 A/B 双版本对比视图
4. [ACTION] 点击评测中心内任意 Trial 的「查看白盒轨迹」按钮后，右侧轨迹面板立即加载并展示该 Trial 的脱敏时间线与 JSON

## 截图与视觉核对说明

字段与数据以 DOM/API 确定性断言为主；若涉及复杂页面排版或防遮挡，可补充基准截图至 `.changes/qa/checkpoints/baselines/`。
