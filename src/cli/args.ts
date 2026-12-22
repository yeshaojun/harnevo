/**
 * CLI 参数解析器（零外部依赖）
 *
 * 职责：解析单次执行命令（`run "<prompt>"`）、交互式 REPL 模式（无参数）及帮助信息。
 */

/** 解析后的 CLI 执行模式 */
export type ParsedCliCommand =
  | { mode: 'repl' }
  | { mode: 'run'; prompt: string }
  | { mode: 'help' }
  | { mode: 'error'; message: string }

/** 返回极简 CLI 用法说明 */
export function formatCliUsage(): string {
  return [
    'Harnevo CLI (Slice 0)',
    '',
    '用法:',
    '  pnpm dev                      进入交互式 REPL 模式（输入 /exit 或 Ctrl+C 退出）',
    '  pnpm dev -- run "<prompt>"    单次执行并退出',
    '  pnpm dev -- --help            显示此帮助信息',
  ].join('\n')
}

/**
 * 解析命令行参数。
 *
 * Why: 不同版本 pnpm / shell 在执行 `pnpm dev -- run "ping"` 时可能保留前置 `--`，
 * 因此在解析前主动剥离单个前置 `--`，避免用户因分隔符差异触发未知命令报错。
 */
export function parseCliArgs(rawArgs: readonly string[]): ParsedCliCommand {
  const args = rawArgs[0] === '--' ? rawArgs.slice(1) : [...rawArgs]

  if (args.length === 0) {
    return { mode: 'repl' }
  }

  const [command, ...rest] = args
  if (command === '-h' || command === '--help' || command === 'help') {
    return { mode: 'help' }
  }

  if (command === 'run') {
    const prompt = rest.join(' ').trim()
    if (!prompt) {
      return { mode: 'error', message: '缺少输入内容：请提供要执行的文本，例如 run "ping"。' }
    }
    return { mode: 'run', prompt }
  }

  return {
    mode: 'error',
    message: `未知命令 "${command}"。仅支持无参数（交互模式）、run "<prompt>" 或 --help。`,
  }
}
