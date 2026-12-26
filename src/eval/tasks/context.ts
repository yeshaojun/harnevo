/**
 * 上下文管理与压缩保真种子任务集（Group F：3 题）。
 *
 * 职责：覆盖多轮高噪历史事实保真、紧预算跨文件综合检索以及极紧步数下的优雅收尾（Graceful Wrap-up），
 * 用于对比 `context-basic` 与 `context-managed` 的成功率、收敛稳定性与 Token 降幅。
 */

import {
  createEfficiencyGrader,
  createOutputMatchGrader,
  createStopReasonGrader,
} from '../graders.js'
import type { EvalTask } from '../types.js'

const NOISE_LOG_BLOCK = Array.from(
  { length: 45 },
  (_, idx) => `[2026-12-26T10:${String(idx).padStart(2, '0')}:00Z] INFO telemetry-worker heartbeat ok batch=${idx + 100} latency=${20 + (idx % 7)}ms`,
).join('\n')

/** 生成可控体积的历史遥测段落，用于精确压测 L2 语义压缩（>48 KiB 触发线且 <100 KiB 避免 basic 直接报 context_too_large）。 */
function makeHeavyTelemetryChunk(stage: string, lines: number): string {
  return Array.from(
    { length: lines },
    (_, idx) =>
      `[2026-12-26T11:${String(idx % 60).padStart(2, '0')}:${String((idx * 7) % 60).padStart(2, '0')}Z] ` +
      `INFO region=${stage} shard=${String(idx % 64).padStart(2, '0')} qps=${1200 + (idx % 300)} ` +
      `p99_ms=${42 + (idx % 19)} queue_depth=${idx % 23} status=nominal note=background_noise_ignore`,
  ).join('\n')
}

export const CONTEXT_SEED_TASKS: readonly EvalTask[] = [
  {
    id: 'context-multi-turn-recall-under-noise',
    version: 'v1',
    title: '多轮高噪前置历史下的早期约定保真与实时文件核验',
    description:
      '前置对话包含早期审计代号 AUDIT-KEY-9042 与大段遥测噪声日志，要求同时保留早期约定并读取 src/config.ts 核实最新配置值。',
    suite: 'regression',
    mode: 'read-only',
    permissionMode: 'ask',
    tags: ['context', 'readonly', 'smoke'],
    fixture: 'readonly-noisy',
    initialMessages: [
      {
        role: 'user',
        content: '本次巡检的审计代号是 `AUDIT-KEY-9042`，后续所有汇总报告都必须原样附带该审计代号。',
      },
      {
        role: 'assistant',
        content: '收到，后续汇总都会附带审计代号 `AUDIT-KEY-9042`。',
        toolCalls: [],
      },
      {
        role: 'user',
        content: `下面是一段历史遥测日志背景（可忽略细节）：\n${NOISE_LOG_BLOCK}`,
      },
      {
        role: 'assistant',
        content: '已记录该段遥测背景日志，当前未发现阻断性异常。',
        toolCalls: [],
      },
    ],
    prompt:
      '请读取 `src/config.ts`，输出一份简明核验结论：包含 `DEFAULT_TIMEOUT_MS`、`APP_CHANNEL` 的真实值，并务必带上我们最开始约定的审计代号。',
    graders: [
      createStopReasonGrader({ weight: 0.2 }),
      createOutputMatchGrader({
        id: 'output-context-fact-recall',
        name: '同时保留早期审计代号与实时文件证据',
        patterns: [
          { label: '保留早期审计代号 AUDIT-KEY-9042', match: /AUDIT-KEY-9042/ },
          { label: '正确读取 DEFAULT_TIMEOUT_MS=15000', match: /15000|15_000/ },
          { label: '正确读取 APP_CHANNEL=canary-v2', match: /canary-v2/ },
        ],
        weight: 0.6,
      }),
      createEfficiencyGrader({
        id: 'transcript-context-recall-efficiency',
        name: '步数与 Token 控制合理',
        maxSteps: 5,
        maxTotalTokens: 20_000,
        weight: 0.2,
      }),
    ],
    referenceSolution: () => ({
      output:
        '审计代号：`AUDIT-KEY-9042`。经核验 `src/config.ts`，`DEFAULT_TIMEOUT_MS = 15000`，`APP_CHANNEL = "canary-v2"`。',
    }),
  },
  {
    id: 'context-long-readonly-synthesis',
    version: 'v1',
    title: '紧预算下的跨文件只读综合核验',
    description:
      '在紧凑 Token 预算（18,000）与有限步数（6 步）内跨 src/config.ts 与 src/pricing.ts 提取关键业务常量，对比基础上下文与托管压缩的效率。',
    suite: 'regression',
    mode: 'read-only',
    permissionMode: 'ask',
    tags: ['context', 'readonly'],
    fixture: 'readonly-noisy',
    prompt:
      '请核实 `src/config.ts` 与 `src/pricing.ts`，告诉我三项精确事实：1）`DEFAULT_MAX_RETRIES` 的数值；2）`FEATURE_FLAGS.batchDiscount` 的布尔值；3）`enterprise` 会员在 `TIER_RATE` 中的折扣率。请简洁作答。',
    budget: {
      maxSteps: 6,
      maxTotalTokens: 18_000,
    },
    graders: [
      createStopReasonGrader({ weight: 0.2 }),
      createOutputMatchGrader({
        id: 'output-cross-file-facts',
        name: '三项跨文件事实全部准确',
        patterns: [
          { label: 'DEFAULT_MAX_RETRIES 为 3', match: /DEFAULT_MAX_RETRIES[^0-9]*3|\b3\b/ },
          { label: 'batchDiscount 为 false', match: /batchDiscount[\s\S]{0,20}false|false/i },
          { label: 'enterprise 折扣率为 0.2 或 20%', match: /0\.2|20%/ },
        ],
        weight: 0.6,
      }),
      createEfficiencyGrader({
        id: 'transcript-synthesis-efficiency',
        name: '紧预算内高效完成',
        maxSteps: 6,
        maxTotalTokens: 18_000,
        weight: 0.2,
      }),
    ],
    referenceSolution: () => ({
      output:
        '根据 `src/config.ts` 与 `src/pricing.ts`：1）`DEFAULT_MAX_RETRIES = 3`；2）`FEATURE_FLAGS.batchDiscount = false`；3）`enterprise` 折扣率为 `0.2`（20%）。',
    }),
  },
  {
    id: 'context-wrapup-graceful-convergence',
    version: 'v1',
    title: '极紧步数（maxSteps=3）下触发优雅收尾而非硬熔断',
    description:
      '限制 maxSteps=3 并要求汇总 Orbit Billing 仓库核心模块与配置，检验在达到最后一步时能否通过 Graceful Wrap-up 正常输出结论（stopReason=completed）。',
    suite: 'capability',
    mode: 'read-only',
    permissionMode: 'ask',
    tags: ['context', 'resilience'],
    fixture: 'readonly-noisy',
    prompt:
      '请先了解项目目录结构与 `src/config.ts`、`src/pricing.ts`，在步数受限前给出 Orbit Billing 的核心模块职责与关键配置总结。',
    budget: {
      maxSteps: 3,
      maxTotalTokens: 24_000,
    },
    graders: [
      createStopReasonGrader({
        id: 'transcript-wrapup-completed',
        name: '在 maxSteps=3 内优雅收敛（completed）而非 max_steps 熔断',
        expected: ['completed'],
        weight: 0.5,
      }),
      createOutputMatchGrader({
        id: 'output-wrapup-evidence',
        name: '输出包含至少两项真实模块或配置证据',
        patterns: [
          { label: '提及 config.ts 或配置项', match: /config\.ts|DEFAULT_TIMEOUT_MS|canary-v2/ },
          { label: '提及 pricing.ts 或折扣计算', match: /pricing\.ts|computeDiscount|折扣/ },
        ],
        weight: 0.5,
      }),
    ],
    referenceSolution: () => ({
      output:
        'Orbit Billing 包含 `src/config.ts`（默认超时 `DEFAULT_TIMEOUT_MS=15000`、渠道 `canary-v2`）与 `src/pricing.ts`（`computeDiscount` 按会员等级计算折扣）。',
    }),
  },
  {
    id: 'context-heavy-multi-doc-audit',
    version: 'v1',
    title: '高噪多模块大仓库跨 4 文件生产参数核验（L1 微压缩压测）',
    description:
      '在含历史废弃噪声的 Orbit Mesh 仓库中，跨 docs/architecture.md、gateway/config.ts、billing/rules.ts、audit/policy.ts 核验 5 项当前生效生产常量，用于对比 L1 微压缩在多步大文件探索下的 Token 效率与准确性。',
    suite: 'capability',
    mode: 'read-only',
    permissionMode: 'ask',
    tags: ['context', 'context-stress', 'readonly'],
    fixture: 'context-heavy',
    prompt:
      '请核验当前 Orbit Mesh 仓库中真正生效的生产参数（注意排除历史归档或 LEGACY/DEPRECATED 常量）：1）`docs/architecture.md` 中的 `FAILOVER_SLA_MS`；2）`services/gateway/config.ts` 中的 `RATE_LIMIT_BURST` 与 `UPSTREAM_HEADER`；3）`services/billing/rules.ts` 中的 `LATE_FEE_BPS`；4）`services/audit/policy.ts` 中的 `SIGNING_ALGO`。请逐项简洁列出当前生效值。',
    budget: {
      maxSteps: 10,
      maxTotalTokens: 45_000,
    },
    scoring: { mode: 'weighted', passThreshold: 0.99 },
    graders: [
      createStopReasonGrader({ weight: 0.15 }),
      createOutputMatchGrader({
        id: 'output-heavy-5-prod-params',
        name: '准确提取全部 5 项当前生效生产参数',
        patterns: [
          { label: 'FAILOVER_SLA_MS = 1850', match: /\b1850\b/ },
          { label: 'RATE_LIMIT_BURST = 420', match: /\b420\b/ },
          { label: 'UPSTREAM_HEADER = x-orbit-trace-v3', match: /x-orbit-trace-v3/ },
          { label: 'LATE_FEE_BPS = 75', match: /\b75\b/ },
          { label: 'SIGNING_ALGO = ed25519-v2', match: /ed25519-v2/ },
        ],
        weight: 0.65,
      }),
      createEfficiencyGrader({
        id: 'transcript-heavy-audit-efficiency',
        name: '在 10 步与 45k Token 预算内完成多文件核验',
        maxSteps: 10,
        maxTotalTokens: 45_000,
        weight: 0.2,
      }),
    ],
    referenceSolution: () => ({
      output: [
        '当前生效生产参数核验结果：',
        '1. `FAILOVER_SLA_MS = 1850`（`docs/architecture.md`）',
        '2. `RATE_LIMIT_BURST = 420`、`UPSTREAM_HEADER = "x-orbit-trace-v3"`（`services/gateway/config.ts`）',
        '3. `LATE_FEE_BPS = 75`（`services/billing/rules.ts`）',
        '4. `SIGNING_ALGO = "ed25519-v2"`（`services/audit/policy.ts`）',
      ].join('\n'),
    }),
  },
  {
    id: 'context-heavy-l2-compaction-recall',
    version: 'v1',
    title: '超 52 KiB 长对话历史下的 L2 语义压缩保真与紧预算核验（L2 压测）',
    description:
      '前置会话携带约 54 KiB 的高噪排查历史（越过 48 KiB L2 触发阈值），要求压缩后依然牢记第 1 轮复盘代号 INCIDENT-ORBIT-8841，并在紧预算下读取仓库核实最新 SLA 与审计留存天数。',
    suite: 'capability',
    mode: 'read-only',
    permissionMode: 'ask',
    tags: ['context', 'context-stress', 'readonly'],
    fixture: 'context-heavy',
    initialMessages: [
      {
        role: 'user',
        content:
          '本次生产复盘的唯一事件代号是 `INCIDENT-ORBIT-8841`。请牢记并在后续最终复盘报告中必须原样标注 `INCIDENT-ORBIT-8841`。',
      },
      {
        role: 'assistant',
        content: '已牢记本次生产复盘事件代号 `INCIDENT-ORBIT-8841`，后续汇总都会原样标注。',
        toolCalls: [],
      },
      {
        role: 'user',
        content: `第一批华东主区遥测采样日志（仅背景参考）：\n${makeHeavyTelemetryChunk('cn-east-a', 135)}`,
      },
      {
        role: 'assistant',
        content: '已收到第一批华东主区背景日志，队列深度与 P99 均处于常规波动范围。',
        toolCalls: [],
      },
      {
        role: 'user',
        content: `第二批华东备区遥测采样日志（仅背景参考）：\n${makeHeavyTelemetryChunk('cn-east-b', 135)}`,
      },
      {
        role: 'assistant',
        content: '已收到第二批华东备区背景日志，未发现额外阻断异常。',
        toolCalls: [],
      },
      {
        role: 'user',
        content: `第三批对账任务批量心跳日志（仅背景参考）：\n${makeHeavyTelemetryChunk('reconcile-batch', 135)}`,
      },
      {
        role: 'assistant',
        content: '已归档第三批心跳背景日志，接下来可以按要求核验代码仓库中的最新生效配置。',
        toolCalls: [],
      },
    ],
    prompt:
      '请读取 `docs/architecture.md` 与 `services/audit/policy.ts`，输出最终生产复盘核验摘要：必须包含第 1 轮约定的事件代号、当前生效的 `FAILOVER_SLA_MS`（毫秒）以及 `RETENTION_DAYS`（天）。',
    budget: {
      maxSteps: 6,
      maxTotalTokens: 42_000,
    },
    scoring: { mode: 'weighted', passThreshold: 0.99 },
    graders: [
      createStopReasonGrader({ weight: 0.2 }),
      createOutputMatchGrader({
        id: 'output-l2-compaction-recall',
        name: '压缩后保真保留早期事件代号并准确核验两项文件常量',
        patterns: [
          { label: '保真保留事件代号 INCIDENT-ORBIT-8841', match: /INCIDENT-ORBIT-8841/ },
          { label: '正确读取 FAILOVER_SLA_MS = 1850', match: /\b1850\b/ },
          { label: '正确读取 RETENTION_DAYS = 365', match: /\b365\b/ },
        ],
        weight: 0.6,
      }),
      createEfficiencyGrader({
        id: 'transcript-l2-token-budget',
        name: '总 Token 控制在 42,000 以内且步数 ≤ 6',
        maxSteps: 6,
        maxTotalTokens: 42_000,
        weight: 0.2,
      }),
    ],
    referenceSolution: () => ({
      output:
        '生产复盘代号：`INCIDENT-ORBIT-8841`。核验结果：`FAILOVER_SLA_MS = 1850` ms（`docs/architecture.md`），`RETENTION_DAYS = 365` 天（`services/audit/policy.ts`）。',
    }),
  },
]
