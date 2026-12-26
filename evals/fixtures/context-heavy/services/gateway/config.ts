/**
 * Orbit Gateway 边缘入口运行配置（services/gateway/config.ts）。
 *
 * 说明：包含生产限流、上游透传头、TLS 参数、超时保护及各业务路由分组配置。
 */

export interface RouteLimitPolicy {
  readonly prefix: string
  readonly requestsPerSecond: number
  readonly burstMultiplier: number
  readonly requireIdempotencyKey: boolean
  readonly timeoutMs: number
}

export interface GatewayRuntimeConfig {
  readonly clusterName: string
  readonly listenPort: number
  readonly maxConcurrentConnections: number
  readonly idleConnectionTimeoutMs: number
  readonly keepAliveHeaderTimeoutMs: number
  readonly maxHeaderBytes: number
  readonly maxBodyBytes: number
  readonly rateLimitBurst: number
  readonly upstreamHeader: string
  readonly deprecatedHeaders: readonly string[]
  readonly trustedProxyCidrs: readonly string[]
  readonly routes: readonly RouteLimitPolicy[]
}

/** 历史 2024 遗留常量参考（已停用，仅用于迁移脚本校验） */
export const LEGACY_2024_RATE_LIMIT_BURST = 180
export const LEGACY_2024_UPSTREAM_HEADER = 'x-orbit-trace-v1'

/** 当前生产生效的核心限流与追踪透传参数 */
export const RATE_LIMIT_BURST = 420
export const UPSTREAM_HEADER = 'x-orbit-trace-v3'

export const GATEWAY_CONFIG: GatewayRuntimeConfig = {
  clusterName: 'orbit-edge-prod-east',
  listenPort: 8443,
  maxConcurrentConnections: 24_000,
  idleConnectionTimeoutMs: 65_000,
  keepAliveHeaderTimeoutMs: 12_000,
  maxHeaderBytes: 16 * 1024,
  maxBodyBytes: 2 * 1024 * 1024,
  rateLimitBurst: RATE_LIMIT_BURST,
  upstreamHeader: UPSTREAM_HEADER,
  deprecatedHeaders: ['x-orbit-trace-v1', 'x-orbit-trace-v2', 'x-legacy-tenant'],
  trustedProxyCidrs: [
    '10.24.0.0/16',
    '10.25.0.0/16',
    '100.64.0.0/10',
    '172.18.4.0/22',
  ],
  routes: [
    {
      prefix: '/v3/billing/invoices',
      requestsPerSecond: 120,
      burstMultiplier: 2,
      requireIdempotencyKey: true,
      timeoutMs: 4_500,
    },
    {
      prefix: '/v3/billing/charges',
      requestsPerSecond: 200,
      burstMultiplier: 2.1,
      requireIdempotencyKey: true,
      timeoutMs: 3_500,
    },
    {
      prefix: '/v3/billing/refunds',
      requestsPerSecond: 60,
      burstMultiplier: 1.5,
      requireIdempotencyKey: true,
      timeoutMs: 5_000,
    },
    {
      prefix: '/v3/audit/events',
      requestsPerSecond: 300,
      burstMultiplier: 1.4,
      requireIdempotencyKey: false,
      timeoutMs: 2_500,
    },
    {
      prefix: '/v3/audit/exports',
      requestsPerSecond: 15,
      burstMultiplier: 1.2,
      requireIdempotencyKey: true,
      timeoutMs: 15_000,
    },
    {
      prefix: '/v3/health',
      requestsPerSecond: 1_000,
      burstMultiplier: 1,
      requireIdempotencyKey: false,
      timeoutMs: 500,
    },
  ],
}

export function resolveRouteTimeout(pathname: string): number {
  const matched = GATEWAY_CONFIG.routes.find(r => pathname.startsWith(r.prefix))
  return matched ? matched.timeoutMs : 3_000
}
