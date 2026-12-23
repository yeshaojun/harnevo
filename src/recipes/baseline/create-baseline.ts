/**
 * 探针基线装配清单（Baseline Recipe · Slice 0，非当前默认 CLI 入口）
 *
 * 职责：创建 Cordis 上下文，按声明式清单挂载当前阶段插件，并对外暴露符合
 * `HarnessRuntime` 契约的运行与回收接口。
 * 边界与依赖方向：仅通过公开出口引用 `kernel` 与 `plugins/*`，不依赖 `cli`。
 */

import { Context, type Component, type Fiber } from 'cordis'
import type { HarnessRuntime, RunResult, RuntimeStatus } from '../../kernel/index.js'
import { ProbeService, echoProbePlugin } from '../../plugins/probe/index.js'

/** Baseline Recipe 初始化配置 */
export interface BaselineRecipeOptions {
  /** 可选生命周期日志回调（供 CLI 打印或测试断言） */
  onLifecycleLog?: (message: string) => void
}

interface BaselineAppResult {
  probeFiber: Fiber<ProbeService>
  echoFiber: Fiber<void>
}

/**
 * 创建并启动 Slice 0 基线运行时实例。
 *
 * Why: 在 Cordis v4 中，直接调用 `root.fiber.dispose()` 会重启根 Fiber 而非彻底终止；
 * 因此将整套 Recipe 包裹在一个子组件 Fiber（`appFiber`）内挂载，调用 `dispose()` 时
 * 销毁 `appFiber` 即可保证所有服务与子插件级联进入 `DISPOSED` 状态。
 */
export async function createBaselineRuntime(
  options: BaselineRecipeOptions = {},
): Promise<HarnessRuntime> {
  const root = new Context()
  let status: RuntimeStatus = 'idle'
  let disposePromise: Promise<void> | undefined
  let handles: BaselineAppResult | undefined

  const baselineApp: Component.Object<void> = {
    name: 'recipe-baseline',
    apply(ctx: Context) {
      const probeFiber = ctx.use(ProbeService, {
        onLifecycleLog: options.onLifecycleLog,
      })
      const echoFiber = ctx.use(echoProbePlugin)
      handles = { probeFiber, echoFiber }
    },
  }

  const appFiber = root.use(baselineApp)
  await appFiber
  if (!handles) {
    throw new Error('Baseline recipe failed to initialize plugin handles')
  }
  const probe = await handles.probeFiber
  await handles.echoFiber

  return {
    async run(input: string, signal?: AbortSignal): Promise<RunResult> {
      const start = performance.now()
      if (status === 'disposing' || status === 'disposed') {
        return {
          output: 'Runtime is already disposed.',
          stopReason: 'error',
          durationMs: Math.round(performance.now() - start),
        }
      }
      if (signal?.aborted) {
        return {
          output: 'Run cancelled before execution.',
          stopReason: 'cancelled',
          durationMs: Math.round(performance.now() - start),
        }
      }

      status = 'running'
      try {
        const output = probe.handle(input)
        return {
          output,
          stopReason: 'completed',
          durationMs: Math.round(performance.now() - start),
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return {
          output: `Execution failed: ${message}`,
          stopReason: 'error',
          durationMs: Math.round(performance.now() - start),
        }
      } finally {
        if (status === 'running') {
          status = 'idle'
        }
      }
    },

    async dispose(): Promise<void> {
      if (disposePromise) {
        return disposePromise
      }
      status = 'disposing'
      disposePromise = (async () => {
        await appFiber.dispose()
        status = 'disposed'
      })()
      return disposePromise
    },

    getStatus(): RuntimeStatus {
      return status
    },
  }
}
