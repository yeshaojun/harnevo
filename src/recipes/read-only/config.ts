/** 本 Recipe 的本地配置加载：只解析，不执行 .env，也不输出任何凭证值。 */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseEnv } from 'node:util'
import type { LoopBudget, ThinkingMode } from '../../kernel/index.js'
import type { ChatModelOptions } from '../../plugins/model-openai-chat/index.js'

export interface ReadonlyConfig {
  model: ChatModelOptions
  thinking?: ThinkingMode
  budget: LoopBudget
}

/** 跨项目 `.env` 分层回退选项（优先级：进程 env > 目标项目 `.env` > `~/.harnevo/.env` > fallbackRoots `.env`）。 */
export interface LoadConfigOptions {
  /** 可选回退配置根目录列表（例如启动时的原工作区），当目标业务项目不含 `.env` 时复用模型配置。 */
  readonly fallbackRoots?: readonly string[]
  /** 可覆盖用户家目录（默认 os.homedir()），便于隔离测试。 */
  readonly homeDir?: string
}

/** 用户未覆盖时使用的 Recipe 底线（面向现代百万上下文模型尺度）；内核本身不持有供应商/应用默认值。 */
export const defaultBudget: LoopBudget = {
  maxSteps: 16, maxDurationMs: 180_000, modelTimeoutMs: 120_000, toolTimeoutMs: 15_000,
  maxOutputTokens: 16_384, maxTotalTokens: 300_000, maxToolOutputBytes: 32_768,
}

async function readEnvFileOptional(filePath: string, strictUnreadable: boolean): Promise<NodeJS.Dict<string>> {
  try {
    return parseEnv(await readFile(filePath, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    if (strictUnreadable) throw new Error('model_env_unreadable')
    return {}
  }
}

export async function loadConfig(root: string, options: LoadConfigOptions = {}): Promise<ReadonlyConfig> {
  const home = resolve(options.homeDir ?? homedir())
  const mergedFileEnv: NodeJS.Dict<string> = {}

  // 1. 低优先级：回退启动目录 .env（如从 harnevo 仓库启动后切去外部业务项目）
  for (const fallbackRoot of [...(options.fallbackRoots ?? [])].reverse()) {
    const resolvedFallback = resolve(fallbackRoot)
    if (resolvedFallback === resolve(root)) continue
    Object.assign(mergedFileEnv, await readEnvFileOptional(join(resolvedFallback, '.env'), false))
  }
  // 2. 中优先级：全局用户配置 ~/.harnevo/.env
  Object.assign(mergedFileEnv, await readEnvFileOptional(join(home, '.harnevo', '.env'), false))
  // 3. 高优先级：当前项目根目录 .env
  Object.assign(mergedFileEnv, await readEnvFileOptional(join(root, '.env'), true))

  const env = { ...mergedFileEnv, ...process.env }
  const required = (name: string) => {
    const value = env[name]?.trim()
    if (!value) throw new Error(`缺少模型配置 ${name}，请填写项目 .env 或全局 ~/.harnevo/.env。`)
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
