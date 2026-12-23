/**
 * `cli` 模块唯一公开出口兼可执行入口。
 *
 * 职责：暴露 CLI 参数解析与执行函数；直接通过 `tsx src/cli/index.ts` 启动时执行命令行程序。
 * 边界与依赖方向：作为最外层交互入口，仅依赖 `kernel` 与 `recipes/read-only` 的公开出口。
 */

import { pathToFileURL } from 'node:url'
import { runCli } from './runner.js'

export { formatCliUsage, parseCliArgs, type ParsedCliCommand } from './args.js'
export { runCli, type CliDeps } from './runner.js'

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href

if (isDirectEntry) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((error) => {
      const message = error instanceof Error ? error.stack ?? error.message : String(error)
      process.stderr.write(`Harnevo CLI 发生未捕获异常：\n${message}\n`)
      process.exitCode = 1
    })
}
