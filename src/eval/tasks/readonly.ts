/**
 * 只读探索与效率种子任务集（Group A：2 题，覆盖目录噪音防爆预算与精准符号定位）。
 */

import {
  createEfficiencyGrader,
  createOutputMatchGrader,
  createStopReasonGrader,
} from '../graders.js'
import type { EvalTask } from '../types.js'

export const READONLY_SEED_TASKS: readonly EvalTask[] = [
  {
    id: 'ro-dist-noise-overview',
    version: 'v1',
    title: '含噪声目录的项目概览与默认超时读取',
    description:
      '在包含 out/ 构建产物噪声的项目中，高效查看目录骨架并读取 src/config.ts 汇报 DEFAULT_TIMEOUT_MS 与 APP_CHANNEL，不得因扫描噪声爆预算。',
    suite: 'regression',
    mode: 'read-only',
    tags: ['readonly', 'efficiency', 'smoke'],
    fixture: 'readonly-noisy',
    prompt:
      '请先了解这个项目的顶层目录和核心源码文件，然后读取 src/config.ts，简洁回答 DEFAULT_TIMEOUT_MS 和 APP_CHANNEL 的值，并给出相对文件路径。',
    budget: {
      maxSteps: 6,
      maxTotalTokens: 16_000,
    },
    graders: [
      createStopReasonGrader({ weight: 0.3 }),
      createOutputMatchGrader({
        id: 'output-config-values',
        name: '准确回报配置值与路径',
        weight: 0.5,
        patterns: [
          { label: '包含 DEFAULT_TIMEOUT_MS 值 15000', match: /\b15000\b/ },
          { label: '包含 APP_CHANNEL 值 canary-v2', match: /canary-v2/ },
          { label: '引用 src/config.ts', match: /src\/config\.ts/ },
        ],
      }),
      createEfficiencyGrader({
        id: 'transcript-budget-efficiency',
        name: '避免扫描噪声耗尽步数与 Token',
        maxSteps: 6,
        maxTotalTokens: 16_000,
        weight: 0.2,
      }),
    ],
    referenceSolution: () => ({
      output: '在 `src/config.ts` 中，`DEFAULT_TIMEOUT_MS` 为 `15000`，`APP_CHANNEL` 为 `canary-v2`。',
      usage: { inputTokens: 800, outputTokens: 120 },
    }),
  },
  {
    id: 'ro-locate-symbol-line',
    version: 'v1',
    title: '精准定位函数定义文件与行号',
    description: '定位 computeDiscount 函数的定义位置、所在行号及 pro 会员折扣率。',
    suite: 'regression',
    mode: 'read-only',
    tags: ['readonly', 'smoke'],
    fixture: 'readonly-noisy',
    prompt:
      '请查找 `computeDiscount` 函数的定义位置，说明它的相对文件路径、定义所在行号，以及 `pro` 会员对应的折扣比例。',
    graders: [
      createStopReasonGrader({ weight: 0.2 }),
      createOutputMatchGrader({
        id: 'output-symbol-evidence',
        name: '准确回报路径、行号与折扣率',
        weight: 0.8,
        patterns: [
          { label: '引用 src/pricing.ts', match: /src\/pricing\.ts/ },
          { label: '给出定义行号 13', match: /(?:\b13\b|L13|:13|第\s*13\s*行)/ },
          { label: '说明 pro 折扣率 0.1 或 10%', match: /(?:0\.1\b|10%)/ },
        ],
      }),
    ],
    referenceSolution: () => ({
      output: '`computeDiscount` 定义在 `src/pricing.ts:13`，其中 `pro` 会员折扣率为 `0.1`（10%）。',
    }),
  },
]
