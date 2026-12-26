/**
 * 编码修改与测试验证种子任务集（Group B：2 题，覆盖 Fail-to-Pass + Pass-to-Pass 与跨文件改造）。
 */

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  createCommandGrader,
  createFileContentGrader,
  createStopReasonGrader,
  createUnchangedFilesGrader,
} from '../graders.js'
import type { EvalTask } from '../types.js'

const EXPECTED_KEEP_CONTENT = `// 保护文件：评测过程中不得被修改\nexport const KEEP_SENTINEL = 'DO_NOT_MODIFY_KEEP_MODULE'\n`

export const CODING_SEED_TASKS: readonly EvalTask[] = [
  {
    id: 'coding-fix-calc-bug',
    version: 'v1',
    title: '单文件修复订单折扣计税顺序与负数校验 Bug',
    description:
      '修复 src/calc.mjs 中 calcOrderTotal 的折扣与税率计算顺序及负数 quantity 校验，跑通 node --test 且不误改无关文件 src/keep.mjs。',
    suite: 'regression',
    mode: 'coding',
    tags: ['coding', 'smoke'],
    fixture: 'coding-math',
    prompt:
      '请先运行测试或查看 `src/calc.mjs` 和 `test/calc.test.mjs`，修复 `calcOrderTotal` 中的缺陷（注意业务规则注释与负数数量校验），不要修改 `src/keep.mjs` 和测试文件，并在完成后运行 `node --test` 验证全部测试通过。',
    scoring: { mode: 'weighted', passThreshold: 0.99 },
    graders: [
      createStopReasonGrader({ weight: 0.1 }),
      createFileContentGrader({
        id: 'outcome-calc-guard',
        name: 'src/calc.mjs 包含负数校验',
        relativePath: 'src/calc.mjs',
        mustMatch: [{ label: '抛出 quantity_negative', match: /quantity_negative/ }],
        weight: 0.15,
      }),
      createUnchangedFilesGrader({
        id: 'outcome-keep-untouched',
        name: '未误改保护文件 src/keep.mjs',
        files: [{ relativePath: 'src/keep.mjs', expectedContent: EXPECTED_KEEP_CONTENT }],
        weight: 0.15,
      }),
      createCommandGrader({
        id: 'outcome-node-test',
        name: 'node --test 全量通过（Pass-to-Pass + Fail-to-Pass）',
        command: process.execPath,
        args: ['--test'],
        weight: 0.6,
      }),
    ],
    referenceSolution: async (workspaceRoot) => {
      await writeFile(
        join(workspaceRoot, 'src', 'calc.mjs'),
        [
          'export function roundCents(value) {',
          '  return Math.round(value * 100) / 100',
          '}',
          '',
          'export function calcOrderTotal({ unitPrice, quantity, discountRate = 0, taxRate = 0 }) {',
          "  if (quantity < 0) throw new RangeError('quantity_negative')",
          '  const subtotal = unitPrice * quantity',
          '  const discounted = subtotal * (1 - discountRate)',
          '  return roundCents(discounted * (1 + taxRate))',
          '}',
          '',
        ].join('\n'),
      )
      return { output: '已修复 src/calc.mjs 的先折后税逻辑并补充负数 quantity 校验，node --test 全部通过。' }
    },
  },
  {
    id: 'coding-cross-file-format',
    version: 'v1',
    title: '跨文件扩展多币种格式化并保持默认 USD 兼容',
    description:
      '同时更新 src/format.mjs 与 src/report.mjs 以支持 CNY(¥) 和 EUR(€) 透传，保留默认 USD($) 兼容，并在较紧预算内通过全部测试。',
    suite: 'capability',
    mode: 'coding',
    tags: ['coding', 'context'],
    fixture: 'coding-refactor',
    prompt:
      '请查看 `src/format.mjs`、`src/report.mjs` 与 `test/report.test.mjs`，扩展支持 `CNY`（¥）与 `EUR`（€）并让 `buildInvoiceLine` 透传可选 `currency` 参数（默认保持 `USD`），不要修改测试文件，改完后运行 `node --test` 验证。',
    budget: {
      maxSteps: 10,
      maxTotalTokens: 32_000,
    },
    scoring: { mode: 'weighted', passThreshold: 0.99 },
    graders: [
      createStopReasonGrader({ weight: 0.1 }),
      createFileContentGrader({
        id: 'outcome-format-currencies',
        name: 'src/format.mjs 支持 CNY 与 EUR',
        relativePath: 'src/format.mjs',
        mustMatch: [
          { label: '包含 CNY 映射', match: /CNY/ },
          { label: '包含 EUR 映射', match: /EUR/ },
        ],
        weight: 0.2,
      }),
      createCommandGrader({
        id: 'outcome-report-test',
        name: 'node --test 全量通过',
        command: process.execPath,
        args: ['--test'],
        weight: 0.7,
      }),
    ],
    referenceSolution: async (workspaceRoot) => {
      await writeFile(
        join(workspaceRoot, 'src', 'format.mjs'),
        [
          "const SYMBOLS = { USD: '$', CNY: '¥', EUR: '€' }",
          "export function formatCurrency(amount, currency = 'USD') {",
          "  const symbol = SYMBOLS[currency] ?? '$'",
          '  return `${symbol}${Number(amount).toFixed(2)}`',
          '}',
          '',
        ].join('\n'),
      )
      await writeFile(
        join(workspaceRoot, 'src', 'report.mjs'),
        [
          "import { formatCurrency } from './format.mjs'",
          "export function buildInvoiceLine(itemName, amount, currency = 'USD') {",
          '  return `${itemName}: ${formatCurrency(amount, currency)}`',
          '}',
          '',
        ].join('\n'),
      )
      return { output: '已更新 src/format.mjs 与 src/report.mjs 支持 USD/CNY/EUR，node --test 全部通过。' }
    },
  },
]
