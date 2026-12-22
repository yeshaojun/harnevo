import { Context, FiberState } from 'cordis'
import { describe, expect, it } from 'vitest'
import { ProbeService, echoProbePlugin } from './index.js'

describe('plugins/probe (Cordis lifecycle & revertible effects)', () => {
  it('gates dependent plugin until service is ready and cleans up automatically on dispose', async () => {
    const root = new Context()

    // 先挂载下游插件：因为 probe 服务尚未提供，应停留在 PENDING
    const echoFiber = root.use(echoProbePlugin)
    expect(echoFiber.state).toBe(FiberState.PENDING)

    // 再挂载 ProbeService：依赖满足后下游插件自动激活并注册 echo 处理器
    const probeFiber = root.use(ProbeService)
    await probeFiber
    await echoFiber

    expect(echoFiber.state).toBe(FiberState.ACTIVE)
    expect(root.probe.listHandlers()).toEqual(['echo'])
    expect(root.probe.handle('ping')).toBe('[probe:echo] echo(ping)')

    // 仅卸载下游插件：通过 this.ctx.effect 绑定的清理逻辑应自动移除 echo，零残留
    await echoFiber.dispose()
    expect(echoFiber.state).toBe(FiberState.DISPOSED)
    expect(root.probe.listHandlers()).toEqual([])
    expect(root.probe.getLifecycleLog()).toContain('handler:echo:cleaned')

    await probeFiber.dispose()
    expect(probeFiber.state).toBe(FiberState.DISPOSED)
  })

  it('cascades unload to dependent plugin when provided service is disposed', async () => {
    const root = new Context()
    const probeFiber = root.use(ProbeService)
    const echoFiber = root.use(echoProbePlugin)

    const probe = await probeFiber
    await echoFiber
    expect(probe.listHandlers()).toEqual(['echo'])

    // 卸载上游服务时，Cordis 应先卸载所有依赖它的下游 Fiber，清理其注册的处理器
    await probeFiber.dispose()

    expect(probe.listHandlers()).toEqual([])
    expect(probe.getLifecycleLog()).toEqual([
      'service:probe:mounted',
      'handler:echo:registered',
      'handler:echo:cleaned',
      'service:probe:disposed',
    ])
    // 下游 Fiber 本身未被手动 dispose，因依赖消失回到 PENDING 等待服务重新上线
    expect(echoFiber.state).toBe(FiberState.PENDING)

    await echoFiber.dispose()
  })
})
