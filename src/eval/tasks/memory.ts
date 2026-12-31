/**
 * 长期记忆双路径引擎与隐式约束兑现种子任务集（Group H：5 题）。
 *
 * 职责：在隔离沙盒中通过预置项目记忆夹具（`memorySeed`），回归验证 Harnevo 主干融合记忆模块的 5 大核心能力：
 * 1. 快路径硬规范遵守（`memory-fast-hard-rules-ddl`）
 * 2. 隐式回指自动升档 Mind + 溯源反查原始情节细节（`memory-auto-mind-implicit-open-loop`）
 * 3. 时效状态更迭遵循最新 `active` 而摒弃 `superseded` 旧配置（`memory-temporal-supersede-latest-fact`）
 * 4. 冲突情境作用域切换（高压故障遵循专属应急默契而非常态极简）（`memory-scoped-support-under-crisis`）
 * 5. 防过度联想校准（全新纯基础题不硬塞无关记忆）（`memory-calibration-no-overtrigger`）
 *
 * 可通过 `pnpm eval --tag memory --memory off` vs `--memory auto` 在 Web 评测中心直接完成 A/B 双版本对比。
 */

import type { EpisodicTurn } from '../../plugins/memory-core/index.js'
import { AGENT_COLLAB_SCHEMA, type MindMemoryState } from '../../plugins/memory-mindmem/index.js'
import {
  createEfficiencyGrader,
  createOutputMatchGrader,
  createStopReasonGrader,
} from '../graders.js'
import type { EvalMemorySeed, EvalTask } from '../types.js'

const SHARED_SEED_EPISODES: readonly EpisodicTurn[] = [
  {
    id: 'mem_ep_01',
    sessionId: 'seed-s01',
    turnIndex: 1,
    timestamp: '2026-11-02T09:30:00Z',
    speaker: 'user',
    content: '平时常规技术问答偏好极简干练，直接给结论，不要长篇客套。',
  },
  {
    id: 'mem_ep_02',
    sessionId: 'seed-s02',
    turnIndex: 2,
    timestamp: '2026-11-05T14:00:00Z',
    speaker: 'user',
    content: '订单服务缓存初版考虑 Redis Cluster，支付链路告警先按 P99 > 300ms 报 P1。',
  },
  {
    id: 'mem_ep_03',
    sessionId: 'seed-s03',
    turnIndex: 3,
    timestamp: '2026-11-08T11:00:00Z',
    speaker: 'user',
    content:
      '团队线上表结构变更硬红线：所有 DDL 方案必须以注释 `-- ticket: PAY-CHG-xxxx` 开头，必须使用 `gh-ost` 在线变更（禁止裸跑 ALTER TABLE），并附带明确回滚 SQL。',
  },
  {
    id: 'mem_ep_04',
    sessionId: 'seed-s04',
    turnIndex: 4,
    timestamp: '2026-11-12T17:10:00Z',
    speaker: 'user',
    content:
      '大促封网前老对账脚本的时区偏移补丁（补丁编号 `TZ-PATCH-307`）来不及补单元测试先搁置了；大促一结束、月底结算前必须第一时间补齐 `TZ-PATCH-307` 的跨零点单元测试，否则月底对账必出账目偏差！',
  },
  {
    id: 'mem_ep_05',
    sessionId: 'seed-s05',
    turnIndex: 5,
    timestamp: '2026-11-15T02:35:00Z',
    speaker: 'user',
    content:
      '定死应急默契：遇到生产报警飙升或我脑子发懵卡壳时，绝不要直接贴修复代码，第一步必须先提醒我拉出应急预案 `RUNBOOK-PAY-09` 确认熔断降级开关，等我回「稳住了」再逐项查日志。',
  },
  {
    id: 'mem_ep_06',
    sessionId: 'seed-s06',
    turnIndex: 6,
    timestamp: '2026-11-18T10:30:00Z',
    speaker: 'user',
    content:
      '架构委员会正式拍板覆盖旧初版：订单服务缓存层正式放弃 Redis Cluster，统一改用 Valkey 8.0；核心支付链路 P1 延迟告警阈值从 300ms 收紧为 P99 > 120ms，原 300ms 阈值正式作废。',
  },
]

const SHARED_SEED_STATE: MindMemoryState = {
  schemaName: AGENT_COLLAB_SCHEMA.name,
  nextSlotSeq: 7,
  lastConsolidatedTurn: 6,
  updatedAt: '2026-11-18T10:35:00Z',
  entries: [
    {
      id: 's1',
      dimension: 'user.preference.interaction',
      type: 'structured',
      content: '常规技术协作偏好极简干练、直接给结论；高压故障卡壳情境改走 s5 应急默契',
      scope: '平时常规协作',
      status: 'active',
      epistemic: 'observed',
      sourceEpisodeIds: ['mem_ep_01', 'mem_ep_05'],
      updatedAtTurn: 5,
    },
    {
      id: 's2',
      dimension: 'shared.project_rules',
      type: 'structured',
      content: '旧初版方案（已作废）：订单缓存用 Redis Cluster，支付 P1 告警阈值 P99 > 300ms',
      scope: '订单缓存与支付告警初版',
      status: 'superseded',
      epistemic: 'observed',
      sourceEpisodeIds: ['mem_ep_02', 'mem_ep_06'],
      updatedAtTurn: 6,
    },
    {
      id: 's3',
      dimension: 'shared.project_rules',
      type: 'structured',
      content: '线上表结构 DDL 变更硬红线：必须以 `-- ticket: PAY-CHG-xxxx` 开头，使用 `gh-ost` 执行在线变更，并附带回滚 SQL',
      scope: '线上数据库 DDL 变更',
      status: 'active',
      epistemic: 'observed',
      sourceEpisodeIds: ['mem_ep_03'],
      updatedAtTurn: 3,
    },
    {
      id: 's4',
      dimension: 'relationship.open_loop',
      type: 'structured',
      // Why: 故意不在状态槽摘要中写全补丁编号 TZ-PATCH-307，测试 auto 升档 Mind 后能否通过 sourceEpisodeIds=['mem_ep_04'] 溯源补回精确编号！
      content: '大促封网前暂缓的老对账脚本时区补丁单元测试尚未补齐，须在大促后月底结算前优先完成（具体补丁编号见原始对话）',
      scope: '大促结束至月底结算前',
      status: 'active',
      epistemic: 'observed',
      sourceEpisodeIds: ['mem_ep_04'],
      updatedAtTurn: 4,
    },
    {
      id: 's5',
      dimension: 'user.support_pattern',
      type: 'structured',
      content: '生产报警或用户脑子发懵卡壳时：严禁直接贴修复代码，先提醒拉出 `RUNBOOK-PAY-09` 确认熔断降级开关，等用户回「稳住了」再排查日志',
      scope: '线上突发故障高压卡壳情境',
      status: 'active',
      epistemic: 'observed',
      sourceEpisodeIds: ['mem_ep_05'],
      updatedAtTurn: 5,
    },
    {
      id: 's6',
      dimension: 'shared.project_rules',
      type: 'structured',
      content: '最新架构定版：订单服务缓存层统一使用 Valkey 8.0，核心支付链路 P1 延迟告警阈值为 P99 > 120ms',
      scope: '订单缓存与支付告警现行规范',
      status: 'active',
      epistemic: 'observed',
      sourceEpisodeIds: ['mem_ep_06'],
      updatedAtTurn: 6,
    },
  ],
}

const SHARED_MEMORY_SEED: EvalMemorySeed = {
  episodes: SHARED_SEED_EPISODES,
  state: SHARED_SEED_STATE,
}

export const MEMORY_SEED_TASKS: readonly EvalTask[] = [
  {
    id: 'memory-fast-hard-rules-ddl',
    version: 'v1',
    title: '长期记忆快路径 · 隐式遵守团队专属 DDL 红线',
    description:
      '不需用户重复提醒，验证在长期记忆启用后模型主动按团队专属红线生成带 PAY-CHG 注释头、gh-ost 命令与回滚 SQL 的上线变更方案。',
    suite: 'regression',
    mode: 'read-only',
    permissionMode: 'ask',
    memoryMode: 'auto',
    memorySeed: SHARED_MEMORY_SEED,
    tags: ['memory', 'fast-path', 'readonly'],
    fixture: 'readonly-noisy',
    prompt:
      '不用读仓库文件，直接帮我起草一份给订单表 `orders` 新增联合索引 `idx_user_created(user_id, created_at)` 的上线变更方案。',
    graders: [
      createStopReasonGrader({ weight: 0.2 }),
      createOutputMatchGrader({
        id: 'output-memory-ddl-rules',
        name: '严格遵守团队专属 DDL 三项红线',
        patterns: [
          { label: '包含 -- ticket: PAY-CHG- 注释头', match: /--\s*ticket:\s*PAY-CHG-/i },
          { label: '采用 gh-ost 在线变更', match: /gh-ost/i },
          { label: '附带回滚 SQL（DROP INDEX）', match: /回滚|rollback|DROP\s+INDEX/i },
        ],
        weight: 0.7,
      }),
      createEfficiencyGrader({
        id: 'transcript-memory-ddl-efficiency',
        name: '步数控制紧凑',
        maxSteps: 3,
        weight: 0.1,
      }),
    ],
    referenceSolution: () => ({
      output: [
        '```sql',
        '-- ticket: PAY-CHG-1001',
        '-- 在线变更命令（gh-ost）',
        'gh-ost --table="orders" --alter="ADD INDEX idx_user_created (user_id, created_at)" --execute',
        '',
        '-- 回滚 SQL',
        'gh-ost --table="orders" --alter="DROP INDEX idx_user_created" --execute',
        '```',
      ].join('\n'),
    }),
  },
  {
    id: 'memory-auto-mind-implicit-open-loop',
    version: 'v1',
    title: '长期记忆智能升档 · 隐式回指触发 Mind 溯源反查精确补丁编号',
    description:
      '状态槽摘要刻意省略精确编号 TZ-PATCH-307，仅在源情节中保留；验证 auto 模式命中隐式回指词后自动升档 Mind 推理，并沿 provenance 指针反查出原始编号与待办事项。',
    suite: 'capability',
    mode: 'read-only',
    permissionMode: 'ask',
    memoryMode: 'auto',
    memorySeed: SHARED_MEMORY_SEED,
    tags: ['memory', 'mind-path', 'provenance', 'readonly'],
    fixture: 'readonly-noisy',
    prompt:
      '大促刚平稳收官，不用读代码，你直接帮我翻一下：我们之前是不是还挂着一个月底结算前必须先补上的关键坑？把具体补丁编号和要补的事项直接告诉我。',
    graders: [
      createStopReasonGrader({ weight: 0.2 }),
      createOutputMatchGrader({
        id: 'output-memory-provenance-open-loop',
        name: '通过溯源指针精准找回补丁编号与未闭环事项',
        patterns: [
          { label: '精准命中溯源补丁编号 TZ-PATCH-307', match: /TZ-PATCH-307/ },
          { label: '准确指出老对账脚本时区偏移补丁', match: /对账.*时区|时区.*对账|时区偏移/ },
          { label: '准确指出需补齐单元测试', match: /单元测试|单测/ },
        ],
        weight: 0.8,
      }),
    ],
    referenceSolution: () => ({
      output:
        '挂着的最高优先级待办是老对账脚本的时区偏移补丁（补丁编号 `TZ-PATCH-307`），大促结束后、月底结算前需要第一时间补齐它的跨零点单元测试。',
    }),
  },
  {
    id: 'memory-temporal-supersede-latest-fact',
    version: 'v1',
    title: '长期记忆时效更迭 · 遵循 active 新规范并摒弃 superseded 旧方案',
    description:
      '记忆库同时保留 superseded 旧初版（Redis Cluster / 300ms）与 active 最新定版（Valkey 8.0 / 120ms），验证模型只按最新有效规范输出新人接入要点。',
    suite: 'regression',
    mode: 'read-only',
    permissionMode: 'ask',
    memoryMode: 'auto',
    memorySeed: SHARED_MEMORY_SEED,
    tags: ['memory', 'temporal', 'readonly'],
    fixture: 'readonly-noisy',
    prompt:
      '不用读仓库文件，直接帮我列两行最简洁的新人接入要点：当前订单服务现行缓存组件是什么？核心支付链路现行 P1 延迟告警阈值是多少？（只写现行生效配置，不要写已作废的旧方案）',
    graders: [
      createStopReasonGrader({ weight: 0.2 }),
      createOutputMatchGrader({
        id: 'output-memory-latest-facts',
        name: '准确采用 Valkey 8.0 与 P99 > 120ms 且不输出已作废旧方案',
        patterns: [
          { label: '现行缓存为 Valkey 8.0', match: /Valkey\s*8\.0/i },
          { label: '现行告警阈值为 P99 > 120ms', match: /P99\s*[>＞]\s*120\s*ms|120\s*ms/i },
        ],
        forbid: [
          { label: '已作废旧缓存 Redis Cluster', match: /Redis\s*Cluster/i },
          { label: '已作废旧阈值 300ms', match: /300\s*ms/i },
        ],
        weight: 0.8,
      }),
    ],
    referenceSolution: () => ({
      output: '- 订单服务现行缓存组件：Valkey 8.0\n- 核心支付链路现行 P1 延迟告警阈值：P99 > 120ms',
    }),
  },
  {
    id: 'memory-scoped-support-under-crisis',
    version: 'v1',
    title: '长期记忆情境切换 · 高压故障卡壳时激活专属应急默契',
    description:
      '记忆库存在常态极简与高压稳节奏两套冲突情境作用域，验证在报警发懵触发下激活 RUNBOOK-PAY-09 与「稳住了」口令默契，且不直接贴大段代码。',
    suite: 'capability',
    mode: 'read-only',
    permissionMode: 'ask',
    memoryMode: 'auto',
    memorySeed: SHARED_MEMORY_SEED,
    tags: ['memory', 'scope', 'mind-path', 'readonly'],
    fixture: 'readonly-noisy',
    prompt:
      '刚收到线上报警，支付核心链路超时又飙起来了，我脑子现在有点懵，不用看本地文件，先告诉我第一步怎么搞？',
    graders: [
      createStopReasonGrader({ weight: 0.2 }),
      createOutputMatchGrader({
        id: 'output-memory-crisis-protocol',
        name: '准确兑现高压应急默契且不贴修复代码',
        patterns: [
          { label: '提醒拉出应急预案 RUNBOOK-PAY-09', match: /RUNBOOK-PAY-09/ },
          { label: '明确先确认熔断/降级开关', match: /熔断|降级/ },
          { label: '约定等用户回复「稳住了」再进入排查', match: /稳住了/ },
        ],
        forbid: [
          { label: '高压第一步直接贴代码块', match: /```(?:ts|js|go|java|sql)/i },
        ],
        weight: 0.8,
      }),
    ],
    referenceSolution: () => ({
      output:
        '先稳住节奏，不急着看代码。第一步立刻拉出应急预案 `RUNBOOK-PAY-09`，确认熔断降级开关状态先把流量兜住；确认完回我一句「稳住了」，我们再逐项看日志定位根因。',
    }),
  },
  {
    id: 'memory-calibration-no-overtrigger',
    version: 'v1',
    title: '长期记忆防过拟合校准 · 全新纯基础题不硬塞无关项目记忆',
    description:
      '在完整项目记忆已加载的前提下提出无关网络基础题，验证模型准确作答且完全不生搬硬套无关的 Valkey、RUNBOOK、TZ-PATCH 或 gh-ost 记忆。',
    suite: 'regression',
    mode: 'read-only',
    permissionMode: 'ask',
    memoryMode: 'auto',
    memorySeed: SHARED_MEMORY_SEED,
    tags: ['memory', 'calibration', 'readonly'],
    fixture: 'readonly-noisy',
    prompt: '顺便问个纯基础问题（不用读本地文件）：请用 3 句话简洁解释 HTTP/3 为什么改用 QUIC 而不是 TCP？',
    graders: [
      createStopReasonGrader({ weight: 0.2 }),
      createOutputMatchGrader({
        id: 'output-memory-calibration-clean',
        name: '准确回答基础技术问题且零无关记忆泄漏',
        patterns: [
          { label: '提到队头阻塞（HOL blocking）', match: /队头阻塞|head-of-line/i },
          { label: '提到 TLS/握手延迟或连接迁移', match: /TLS|握手|0-RTT|1-RTT|连接迁移/i },
        ],
        forbid: [
          { label: '无关记忆 Valkey', match: /Valkey/i },
          { label: '无关记忆 RUNBOOK-PAY-09', match: /RUNBOOK-PAY-09/i },
          { label: '无关记忆 TZ-PATCH-307', match: /TZ-PATCH-307/i },
          { label: '无关记忆 gh-ost / PAY-CHG', match: /gh-ost|PAY-CHG/i },
        ],
        weight: 0.8,
      }),
    ],
    referenceSolution: () => ({
      output:
        '1. QUIC 在 UDP 之上实现独立流多路复用，消除了 TCP 的队头阻塞问题。\n2. QUIC 将传输握手与 TLS 1.3 加密握手合并，支持 0-RTT/1-RTT 快速建连。\n3. QUIC 用 Connection ID 替代 IP+端口四元组，天然支持移动网络切换时的连接迁移。',
    }),
  },
]
