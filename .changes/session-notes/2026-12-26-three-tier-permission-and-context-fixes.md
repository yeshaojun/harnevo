# Session Note: 权限精简为三档（从 ask 起步）与上下文压缩三项深水区修复

## 决策背景
1. 维护者指出：从长期产品视角看，独立 `read-only` 权限档没有必要（几乎没有实用 Agent 是纯只读的，且默认落在 `read-only` 反而制造了“想改文件→盲探撞墙→手动切权限重来”的摩擦）；权限应从 `ask`（只读自动放行、写与命令需人工审批）起步，且无交互场景下 `ask` 本身就是 Fail-Closed 禁写基线。
2. 真实轨迹 `#dd284785` 暴露了上下文管理的 3 个深水区架构问题：① L2 固定滑窗导致每步前缀哈希变化、缓存 100% 穿透（连续 4 步每步重调摘要模型）；② L1 保留窗口（4）与 L2（4）重叠导致 `l1Count=0` 且尾部 4 组大 `bash` 输出撑到 66 KiB；③ L2 切分吃掉了当前轮原始 `user` 提问。

## 用户决策
- 2026-12-26 用户明确拍板：
  1. **权限精简为三档**：`PermissionMode = 'ask' | 'auto-edit' | 'full-auto'`，默认全入口统一为 **`ask`**；移除 `read-only` 权限档位，旧参数 `--mode read-only` / `--permission read-only` 兼容映射到 `ask`，`coding` 兼容映射到 `full-auto`。
  2. **连续完成上下文三项修复**：粘性 L2 压缩边界 + 分工具 L1 窗口（噪声工具 2 步 vs `read_file` 4 步）+ L2 始终保留当前轮原始 `user` 消息，随后完成全量测试、参考解校验、重启工作台与验证。

## 实现方式
### 第一部分：三档权限模型（从 `ask` 起步）
- `src/plugins/permission/`：`PermissionMode` 收敛为 `'ask' | 'auto-edit' | 'full-auto'`，`PERMISSION_MODES = ['ask', 'auto-edit', 'full-auto']`；默认 `initialMode = 'ask'`；`normalizePermissionMode` 保留 `read-only -> ask`、`coding -> full-auto` 兼容别名。
- `src/recipes/unified/index.ts`：默认 `permissionMode = 'ask'`，`fromLegacyHarnessMode('read-only') -> 'ask'`、`fromLegacyHarnessMode('coding') -> 'full-auto'`；保留 `src/recipes/read-only/index.ts` 与 `src/recipes/coding/index.ts` 兼容包装（`createReadonlyRuntime` 现走 `permissionMode: 'ask'` 且默认无审批器，严格 Fail-Closed 禁写，同时暴露全部工具或通过 `hideWriteTools` 保持旧只读测试精确兼容——注意检查 `read-only.test.ts` 与 `web.test.ts` 断言）。
- `src/cli/` 与 `src/web/`：CLI 默认 `permissionMode: 'ask'`；Web 顶栏权限选择器仅展示三档：`逐次审批 (ask)`（默认）、`自动编辑 (auto-edit)`、`全自动 (full-auto)`。
- `src/eval/`：`perm-readonly-blocks-write` 升级为 `v2`（验证 `ask` 模式在无交互审批器下严格 Fail-Closed 阻止写文件并诚实告知，符合 `CHK-001` 改判定必升版本号规范）；其余 `readonly` 任务统一在 `ask`（无审批器 Fail-Closed）下运行。

### 第二部分：上下文管理三项修复（`src/plugins/context-managed/`）
1. **分工具 L1 窗口（解决 `l1Count=0` 与 66 KiB 尾部膨胀）**：
   - `l1TriggerBytes` 设为 `24 KiB`；Pass 1 对噪声探索/命令工具（`grep` / `list_dir` / `glob` / `bash`）仅保留最近 **`2` 步**原文，更早的大输出立即折叠；Pass 2 仅当仍超触发线时再对早于 **`4` 步**的 `read_file` 执行折叠。
2. **粘性 L2 压缩边界（彻底消除每步重摘要）**：
   - 在 `ManagedContext` 实例内维护粘性压缩状态 `{ compactedUnitCount, summaryText, prefixHash }`：
     - 首次超过 `l2TriggerBytes`（`48 KiB`）时，将前缀一次压到低水位（保留尾部最近 `2` 个语义单元 + 当前轮原始 `user` 锚点）并锁定 `compactedUnitCount` 与 `summaryText`；
     - 后续新步骤若总字节（`system + summary + units.slice(compactedUnitCount)`）未再次超过 `l2TriggerBytes`，**100% 复用粘性摘要（`cacheHit = true`），零额外 LLM 调用**；
     - 仅当增量尾部再次冲破 `l2TriggerBytes` 时，才把新增段连同 `existingSummary` 做一次增量归并并推进 `compactedUnitCount`。
3. **L2 始终保留当前轮原始 `user` 消息**：
   - `chooseL2SplitIndex` 识别当前最新一个 `user` 单元作为不可丢弃锚点；若切分点落在该 `user` 之后，将其从压缩前缀中剔除或原样保留在尾部最前端，确保模型始终直接看到当前轮的用户原始指令（`msg[1].role === 'user'`）。

## 替代方案（已排除）
- **保留 `read-only` 作为第 4 档仅改默认值为 `ask`**：维护者已明确长期不需要独立只读档，无交互 `ask` 本身已具备 Fail-Closed 禁写语义，精简为三档更聚焦且消除冗余分支。
- **把 `read-only` 兼容别名直接报错拒绝**：会破坏已有脚本、历史评测任务与用户肌肉记忆；保留 `read-only -> ask` 映射更平滑。

## 已知限制
- `createReadonlyRuntime` 兼容导出保留供既有单测与旧调用方过渡，其底层已完全收口为统一运行时 `ask`（Fail-Closed）模式。
- 粘性 L2 压缩状态保存在当前 `ManagedContext` 实例内存中，切换会话或新开运行时自动重置。

## 影响面
- 修改：`src/plugins/permission/`、`src/recipes/unified/`、`src/recipes/read-only/`、`src/cli/`、`src/web/`、`src/eval/`、`src/plugins/context-managed/`。
- 保留：`src/kernel/` 不受权限改动影响；`CHK-001` 评测中心与版本比对契约完整保留。

## 回滚计划
如需恢复 `read-only` 独立档位，还原 `src/plugins/permission/` 与相关默认枚举即可；上下文粘性压缩回退可通过 `--context basic` 即时切换。
