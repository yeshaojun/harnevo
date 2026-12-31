---
type: feature-checkpoint
id: CHK-002
feature: "长期记忆双路径引擎与 Web 白盒记忆面板"
origin: feature
owner: "unknown"
status: active
created_at: 2026-12-31
trigger: commit
source: "developer-verified"
paths:
  - "src/plugins/memory-core/**"
  - "src/plugins/memory-mindmem/**"
  - "src/recipes/unified/**"
  - "src/web/**"
tags:
  - "memory"
  - "web"
baselines: []
---

# [CHK-002] 长期记忆双路径引擎与 Web 白盒记忆面板

## 验收入口与前置条件

- 使用授权测试环境或本地固定测试夹具。

## 检查点明细

1. [API] POST /api/memory/mode、/api/memory/consolidate、/api/memory/clear 与 DELETE /api/memory/slots/:id 无 X-Harnevo-Token 必返 403，非法模式返 400，运行中变更返 409，不存在槽位返 404
2. [API] GET /api/memory/episodes 与所有磁盘记忆文件（episodes.jsonl / mind-state.json）必须经 redactText 脱敏，绝不泄露模型密钥；在线 thinking 绝不回写历史情节或状态槽
3. [UI] 顶栏保留对话与轨迹和评测中心并展示长期记忆导航与 #memory-select 四档选择器（auto/fast/mind/off）；记忆面板支持家族与状态筛选、溯源展开、单条删除与清空
4. [ACTION] 每轮 completed 对话结束后自动后台静默提取记忆（单飞尾随续跑且仅在有进展时续跑防自旋），点击状态槽溯源按钮可按需加载原始脱敏对话，切换项目自动隔离刷新记忆库
5. [API] 极薄内核 src/kernel/ 保持零记忆硬编码，记忆仅通过 ContextPolicy 包装接入且默认对注入自定义 model 替身的测试回落 off 防脚本污染

## 截图与视觉核对说明

字段与数据以 DOM/API 确定性断言为主；若涉及复杂页面排版或防遮挡，可补充基准截图至 `.changes/qa/checkpoints/baselines/`。
