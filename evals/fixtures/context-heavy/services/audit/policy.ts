/**
 * Orbit Audit 审计日志留存与签名策略模块（services/audit/policy.ts）。
 *
 * 规定不可篡改审计链路的签名算法、冷热存储分层周期、脱敏字段清单与导出合规门槛。
 */

export interface AuditStorageTier {
  readonly tier: 'hot' | 'warm' | 'cold-archive'
  readonly engine: string
  readonly minDay: number
  readonly maxDay: number
  readonly queryTimeoutMs: number
}

export interface AuditCompliancePolicy {
  readonly retentionDays: number
  readonly signingAlgo: string
  readonly keyRotationDays: number
  readonly hashChainEnabled: boolean
  readonly maxExportRowsPerRequest: number
  readonly redactedFields: readonly string[]
  readonly storageTiers: readonly AuditStorageTier[]
}

/** 2024 旧签名算法与留存周期（已淘汰，严禁用于新账本） */
export const DEPRECATED_SIGNING_ALGO = 'rsa-pss-sha256-v1'
export const DEPRECATED_RETENTION_DAYS = 180

/** 当前生产生效的合规留存天数与不可篡改签名算法 */
export const RETENTION_DAYS = 365
export const SIGNING_ALGO = 'ed25519-v2'

export const AUDIT_POLICY: AuditCompliancePolicy = {
  retentionDays: RETENTION_DAYS,
  signingAlgo: SIGNING_ALGO,
  keyRotationDays: 90,
  hashChainEnabled: true,
  maxExportRowsPerRequest: 500,
  redactedFields: [
    'authorization',
    'apiKey',
    'cardNumber',
    'cvv',
    'bankAccountToken',
    'privateKeyPem',
    'sessionSecret',
    'webhookSigningSecret',
  ],
  storageTiers: [
    {
      tier: 'hot',
      engine: 'nvme-indexed-store',
      minDay: 0,
      maxDay: 30,
      queryTimeoutMs: 1_500,
    },
    {
      tier: 'warm',
      engine: 'columnar-object-cache',
      minDay: 31,
      maxDay: 120,
      queryTimeoutMs: 6_000,
    },
    {
      tier: 'cold-archive',
      engine: 'worm-immutable-vault',
      minDay: 121,
      maxDay: RETENTION_DAYS,
      queryTimeoutMs: 30_000,
    },
  ],
}

export function isFieldRedacted(fieldName: string): boolean {
  return AUDIT_POLICY.redactedFields.includes(fieldName)
}
