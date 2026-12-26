# Orbit Mesh Platform (Context Stress Fixture)

Orbit Mesh 是一个多服务账单与网关平台，本目录用于评测 Agent Harness 在大文件、多模块与高噪声文档下的上下文管理与压缩保真能力。

## 模块导航

| 模块路径 | 职责说明 | 关键关注点 |
| --- | --- | --- |
| `docs/architecture.md` | 全局拓扑、容灾设计与 SLA 指标 | 故障转移阈值与区域降级策略 |
| `docs/changelog-2025.md` | 2025 全年发布变更流水（历史噪声） | 仅供考古参考，非当前生效参数 |
| `services/gateway/config.ts` | 边缘入口限流、熔断与透传请求头 | 突发限流额度与追踪头名称 |
| `services/billing/rules.ts` | 计费周期、滞纳金基点与宽限期规则 | 滞纳金基点与宽限天数 |
| `services/audit/policy.ts` | 审计日志签名算法与合规留存策略 | 留存周期与签名算法版本 |

## 阅读建议

1. 历史变更日志体积较大且包含大量已废弃参数，排查当前生效值时应优先核验 `docs/architecture.md` 与各 `services/*/config|rules|policy.ts`。
2. 所有生产复盘汇总必须引用精确配置键名与数值，不得混淆历史废弃值。
