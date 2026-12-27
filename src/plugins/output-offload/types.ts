/**
 * 大工具输出头尾保留与 Artifact 卸载插件（plugins/output-offload）类型契约。
 *
 * 职责：定义头尾保留比例、脱敏落盘目录、卸载观测事件与 Artifact 元数据。
 * 边界与依赖方向：仅依赖 `plugins/tool-registry` 公开类型；内核零依赖。
 */

/** 卸载至磁盘的单份脱敏大输出元信息。 */
export interface OffloadedArtifactMeta {
  /** 文件安全的唯一 Artifact 标识（不含路径分隔符）。 */
  readonly artifactId: string
  /** 产出该大输出的工具名（例如 bash / grep / read_file）。 */
  readonly toolName: string
  /** 关联的工具调用 ID。 */
  readonly callId: string
  /** 脱敏完整原文的 UTF-8 字节数。 */
  readonly totalBytes: number
  /** 脱敏完整原文的总行数。 */
  readonly totalLines: number
  /** 创建时间（ISO 8601）。 */
  readonly createdAt: string
}

/** 触发大输出卸载时的观测事件（不含敏感原文）。 */
export interface OutputOffloadEvent {
  readonly artifactId?: string
  readonly toolName: string
  readonly callId: string
  readonly originalBytes: number
  readonly returnedBytes: number
  readonly totalLines: number
  readonly persisted: boolean
}

/** `createOutputOffloadPlugin` 配置旋钮。 */
export interface OutputOffloadOptions {
  /** 卸载文件落盘目录（通常为 `<runsDirectory>/artifacts`，必须隔离在工作区源码外）。 */
  readonly artifactsDirectory: string
  /** 超过该字节阈值时触发头尾截断与卸载；默认沿用每次调用的 `maxOutputBytes`。 */
  readonly thresholdBytes?: number
  /** 头部保留占比（0.1..0.8，默认 0.35，其余 0.65 留给尾部以保住测试/构建错误堆栈）。 */
  readonly headRatio?: number
  /** 单份卸载文件落盘体积上限（默认 2 MiB，防止极端命令撑爆磁盘）。 */
  readonly maxArtifactBytes?: number
  /** 可选卸载观测回调。 */
  readonly onOffload?: (event: OutputOffloadEvent) => void
}
