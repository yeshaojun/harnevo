/** 本 Recipe 的本地配置加载：只解析，不执行 .env，也不输出任何凭证值。 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import type { LoopBudget, ThinkingMode } from '../../kernel/index.js'
import type { ChatModelOptions } from '../../plugins/model-openai-chat/index.js'

export interface ReadonlyConfig {
  model: ChatModelOptions
  thinking?: ThinkingMode
  budget: LoopBudget
}

/** 用户未覆盖时使用的 Recipe 底线；内核本身不持有供应商/应用默认值。 */
export const defaultBudget: LoopBudget = {
  maxSteps: 8, maxDurationMs: 120_000, modelTimeoutMs: 60_000, toolTimeoutMs: 5_000,
  maxOutputTokens: 4_096, maxTotalTokens: 20_000, maxToolOutputBytes: 16_384,
}

export async function loadConfig(root: string): Promise<ReadonlyConfig> {
  let file: NodeJS.Dict<string> = {}
  try { file = parseEnv(await readFile(join(root, '.env'), 'utf8')) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('model_env_unreadable') }
  const env = { ...file, ...process.env }
  const required = (name: string) => {
    const value = env[name]?.trim()
    if (!value) throw new Error(`缺少模型配置 ${name}，请填写工作区 .env。`)
    return value
  }
  if (env.HARNEVO_MODEL_PROTOCOL !== 'openai-chat-completions') throw new Error('当前只支持 HARNEVO_MODEL_PROTOCOL=openai-chat-completions。')
  const requested = env.HARNEVO_MODEL_THINKING
  if (requested && requested !== 'enabled' && requested !== 'disabled') throw new Error('HARNEVO_MODEL_THINKING 只接受 enabled / disabled。')
  const thinking = requested === 'enabled' || requested === 'disabled' ? requested : undefined
  const positive = (name: string, fallback: number) => {
    if (!env[name]) return fallback
    const value = Number(env[name])
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`配置 ${name} 必须为正整数。`)
    return value
  }
  return {
    model: { baseUrl: required('HARNEVO_MODEL_BASE_URL'), apiKey: required('HARNEVO_MODEL_API_KEY'), modelId: required('HARNEVO_MODEL_NAME'), reasoningEffort: env.HARNEVO_MODEL_REASONING_EFFORT ?? 'high' },
    ...(thinking ? { thinking } : {}),
    budget: {
      maxSteps: positive('HARNEVO_MAX_STEPS', defaultBudget.maxSteps),
      maxDurationMs: positive('HARNEVO_MAX_DURATION_MS', defaultBudget.maxDurationMs),
      modelTimeoutMs: positive('HARNEVO_MODEL_TIMEOUT_MS', defaultBudget.modelTimeoutMs),
      toolTimeoutMs: positive('HARNEVO_TOOL_TIMEOUT_MS', defaultBudget.toolTimeoutMs),
      maxOutputTokens: positive('HARNEVO_MODEL_MAX_OUTPUT_TOKENS', defaultBudget.maxOutputTokens),
      maxTotalTokens: positive('HARNEVO_MAX_TOTAL_TOKENS', defaultBudget.maxTotalTokens),
      maxToolOutputBytes: positive('HARNEVO_TOOL_MAX_OUTPUT_BYTES', defaultBudget.maxToolOutputBytes),
    },
  }
}
