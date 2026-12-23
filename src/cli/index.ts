#!/usr/bin/env node
/**
 * `cli` 模块唯一公开出口兼全局可执行入口。
 *
 * 职责：暴露 CLI 参数解析与执行函数；直接通过 `harnevo` 全局命令、`node dist/cli/index.js` 或 `tsx src/cli/index.ts` 启动时执行命令行程序。
 * 边界与依赖方向：作为最外层交互入口，仅依赖 `kernel`、`recipes/read-only` 与 `web` 的公开出口。
 */

import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runCli } from './runner.js'

export { formatCliUsage, parseCliArgs, type ParsedCliCommand } from './args.js'
export { runCli, type CliDeps } from './runner.js'

/**
 * 判断当前模块是否为命令行直接入口。
 *
 * Why: 全局安装 `harnevo` 通常以符号链接指向 `dist/cli/index.js`，
 * 若仅比较未解析的 `process.argv[1]` 会误判为非直接入口；使用 `realpathSync` 统一规范化后再比对。
 */
function isDirectEntry(): boolean {
  if (typeof process.argv[1] !== 'string') return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isDirectEntry()) {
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
