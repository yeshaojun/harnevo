/**
 * Skills 渐进式披露加载插件（plugins/skills）类型契约。
 *
 * 职责：定义脱敏技能摘要、内部解析记录与扫描配置；对外仅暴露名称/简介/来源层级，绝不泄露宿主机绝对路径。
 * 边界与依赖方向：仅依赖基础类型；内核零依赖。
 */

/** Skill 来源层级（高优先级覆盖低优先级：project > env > user）。 */
export type SkillSource = 'project' | 'env' | 'user'

/** 对外可安全暴露给 UI / CLI / API 的脱敏技能元数据（不含宿主机绝对路径）。 */
export interface SkillSummary {
  /** 技能唯一名称（来自 SKILL.md YAML frontmatter `name`）。 */
  readonly name: string
  /** 精简后的触发与职责描述（用于 System Prompt L1 目录索引与 UI 提示）。 */
  readonly description: string
  /** 来源层级。 */
  readonly source: SkillSource
}

/** 内部完整解析结果，仅供 `read_skill` 工具在受控沙盒边界内按需读取。 */
export interface ResolvedSkill extends SkillSummary {
  /** 技能目录的物理真实路径。 */
  readonly skillDir: string
  /** `SKILL.md` 文件的物理真实路径。 */
  readonly skillFilePath: string
}

/** Skill 目录扫描与发现选项。 */
export interface SkillsDiscoveryOptions {
  /** 工作区根目录。 */
  readonly workspaceRoot: string
  /** 是否扫描本机用户级 Skills 目录（~/.harnevo/skills、~/.agents/skills、~/.claude/skills），默认 true。 */
  readonly includeUserDirs?: boolean
  /** 额外显式指定的 Skills 扫描目录（优先级介于 project 与 user 之间）。 */
  readonly extraDirs?: readonly string[]
  /** 可注入用户家目录（默认 os.homedir()），便于隔离测试。 */
  readonly homeDir?: string
  /** L1 目录索引中单条描述的最大字符数（默认 140）。 */
  readonly maxDescriptionChars?: number
}
