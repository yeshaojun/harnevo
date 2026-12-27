/**
 * Skills 渐进式披露加载插件（plugins/skills）唯一公开出口。
 *
 * 职责：暴露 Skills 发现扫描、L1 静态 System Prompt 索引构建以及 Cordis `read_skill` 工具插件；
 * 仅在发现至少一个可用技能时注册 `read_skill`，零多余工具 Schema 占用，Fiber 卸载时自动回收。
 * 边界与依赖方向：依赖 `cordis` 与 `plugins/tool-registry` 公开出口；内核零依赖。
 */

import type { Component, Context } from 'cordis'
import { createReadSkillTool } from './read-skill-tool.js'
import type { ResolvedSkill } from './types.js'

export {
  discoverSkills,
  formatSkillsPromptSection,
  parseEnvSkillsDirs,
  parseSkillFrontmatter,
  toSkillSummaries,
} from './loader.js'
export { createReadSkillTool, type ReadSkillArgs } from './read-skill-tool.js'
export type { ResolvedSkill, SkillSource, SkillSummary, SkillsDiscoveryOptions } from './types.js'

/** 创建 Skills Cordis 插件：当已发现技能列表非空时注册只读工具 `read_skill`。 */
export function createSkillsPlugin(skills: readonly ResolvedSkill[]): Component.Object<void> {
  return {
    name: 'plugin-skills',
    inject: ['tools'],
    apply(ctx: Context) {
      if (skills.length === 0) return
      ctx.tools.register(createReadSkillTool(skills))
    },
  }
}
