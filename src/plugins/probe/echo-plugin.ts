/**
 * Slice 0 回显探针插件（echoProbePlugin）
 *
 * 职责：作为 `ProbeService` 的下游消费插件，验证 `inject: ['probe']` 依赖门控与卸载自动清理。
 */

import type { Component, Context } from 'cordis'

/** 回显探针插件定义 */
export const echoProbePlugin: Component.Object<void> = {
  name: 'probe-echo',
  inject: ['probe'],
  apply(ctx: Context) {
    // 直接向 ctx.probe 注册；无需手写卸载代码，Fiber dispose 时由 ProbeService 托管的 effect 自动回收
    ctx.probe.registerHandler('echo', (input) => `echo(${input})`)
  },
}
