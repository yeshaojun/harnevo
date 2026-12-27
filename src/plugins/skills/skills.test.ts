/**
 * Skills 渐进式披露插件（K2）与项目隐藏治理文档放行（K1）行为契约测试：
 * 1. 验证 YAML frontmatter 解析、隐藏备份子目录跳过、project > user 优先级覆盖；
 * 2. 验证 `read_skill` 读完整 SKILL.md、分页、附属参考文档、脱敏与路径穿越硬拦截；
 * 3. 验证 K1 白名单允许读写 `.changes/`、`.cursor/`、`.gitignore` 等，同时 `.env`/`.git`/`.npmrc`/密钥文件永远拒绝；
 * 4. 验证统一运行时自动注入 `<available_skills>` 并可端到端调用 `read_skill` 与直接读写 `.changes/`。
 */

import { Context } from 'cordis'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createUnifiedRuntime, type UnifiedRuntime } from '../../recipes/unified/index.js'
import { createTextRedactor } from '../redaction/index.js'
import { createGlobPlugin } from '../tool-glob/index.js'
import { createListDirPlugin } from '../tool-list-dir/index.js'
import { createReadFilePlugin } from '../tool-read-file/index.js'
import { ToolRegistry } from '../tool-registry/index.js'
import { createWriteFilePlugin } from '../tool-write-file/index.js'
import {
  createSkillsPlugin,
  discoverSkills,
  formatSkillsPromptSection,
  parseSkillFrontmatter,
} from './index.js'

describe('plugins/skills (K2) & hidden governance doc allowlist (K1)', () => {
  let root: string
  let fakeHome: string
  const runtimes: UnifiedRuntime[] = []

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'harnevo-skills-ws-'))
    fakeHome = await mkdtemp(join(tmpdir(), 'harnevo-skills-home-'))
  })

  afterEach(async () => {
    await Promise.all(runtimes.splice(0).map(r => r.dispose()))
    await rm(root, { recursive: true, force: true })
    await rm(fakeHome, { recursive: true, force: true })
  })

  it('parses YAML frontmatter (inline, quoted, block scalar), ignores hidden backup dirs, and prefers project over user', async () => {
    expect(
      parseSkillFrontmatter('---\nname: demo-skill\ndescription: "多行测试"\n---\n# Body'),
    ).toEqual({ name: 'demo-skill', description: '多行测试' })
    expect(
      parseSkillFrontmatter('---\nname: block-skill\ndescription: |\n  第一行说明\n  第二行说明\n---\n'),
    ).toEqual({ name: 'block-skill', description: '第一行说明 第二行说明' })

    // 用户级：正常 loctek-commit + 隐藏旧备份 .loctek-commit-backup-20261130 + 另一个技能
    await mkdir(join(fakeHome, '.agents', 'skills', 'loctek-commit', 'references'), { recursive: true })
    await writeFile(
      join(fakeHome, '.agents', 'skills', 'loctek-commit', 'SKILL.md'),
      '---\nname: loctek-commit\ndescription: 用户级语义提交技能\n---\n# User Commit Workflow\nstep 1\n',
    )
    await writeFile(
      join(fakeHome, '.agents', 'skills', 'loctek-commit', 'references', 'checklist.md'),
      '# Checklist\n- check tests\n',
    )
    await mkdir(join(fakeHome, '.agents', 'skills', '.loctek-commit-backup-20261130'), { recursive: true })
    await writeFile(
      join(fakeHome, '.agents', 'skills', '.loctek-commit-backup-20261130', 'SKILL.md'),
      '---\nname: legacy-backup-only\ndescription: 应该被自动忽略的隐藏备份目录\n---\n# Old\n',
    )
    await mkdir(join(fakeHome, '.agents', 'skills', 'user-only'), { recursive: true })
    await writeFile(
      join(fakeHome, '.agents', 'skills', 'user-only', 'SKILL.md'),
      '---\nname: user-only\ndescription: 仅用户级存在的技能\n---\n# User Only\n',
    )

    // 项目级同名覆盖 loctek-commit
    await mkdir(join(root, '.harnevo', 'skills', 'loctek-commit'), { recursive: true })
    await writeFile(
      join(root, '.harnevo', 'skills', 'loctek-commit', 'SKILL.md'),
      '---\nname: loctek-commit\ndescription: 项目级覆盖的语义提交技能\n---\n# Project Commit Workflow\nsecret=sk-skill-secret-123456\n',
    )

    const discovered = await discoverSkills({
      workspaceRoot: root,
      homeDir: fakeHome,
      includeUserDirs: true,
    })

    expect(discovered.map(s => ({ name: s.name, source: s.source, description: s.description }))).toEqual([
      { name: 'loctek-commit', source: 'project', description: '项目级覆盖的语义提交技能' },
      { name: 'user-only', source: 'user', description: '仅用户级存在的技能' },
    ])

    const promptSection = formatSkillsPromptSection(discovered)
    expect(promptSection).toContain('<available_skills>')
    expect(promptSection).toContain('- loctek-commit: 项目级覆盖的语义提交技能')
    expect(promptSection).not.toContain('legacy-backup-only')
  })

  it('reads SKILL.md and auxiliary files safely via read_skill while redacting secrets and blocking traversal', async () => {
    await mkdir(join(fakeHome, '.agents', 'skills', 'loctek-commit', 'references'), { recursive: true })
    await writeFile(
      join(fakeHome, '.agents', 'skills', 'loctek-commit', 'SKILL.md'),
      '---\nname: loctek-commit\ndescription: 语义提交\n---\n# Workflow\n1. run check\n2. token=sk-secret-abc12345\n',
    )
    await writeFile(
      join(fakeHome, '.agents', 'skills', 'loctek-commit', 'references', 'rules.md'),
      'rule-A: always validate intent\n',
    )
    await writeFile(join(fakeHome, '.agents', 'skills', 'outside.txt'), 'TOP_SECRET_OUTSIDE')

    const skills = await discoverSkills({ workspaceRoot: root, homeDir: fakeHome, includeUserDirs: true })

    const ctxRoot = new Context()
    const regFiber = ctxRoot.use(ToolRegistry, { redactText: createTextRedactor(['sk-secret-abc12345']) })
    const skillFiber = ctxRoot.use(createSkillsPlugin(skills))
    const registry = await regFiber
    await skillFiber

    try {
      const mainRes = await registry.execute(
        { id: 's1', name: 'read_skill', arguments: { name: 'loctek-commit' } },
        new AbortController().signal,
        8192,
      )
      expect(mainRes.status).toBe('success')
      expect(mainRes.output).toContain('[baseDir=')
      expect(mainRes.output).toContain('references/rules.md')
      expect(mainRes.output).toContain('# Workflow')
      expect(mainRes.output).not.toContain('sk-secret-abc12345')
      expect(mainRes.output).toContain('[REDACTED]')

      const auxRes = await registry.execute(
        { id: 's2', name: 'read_skill', arguments: { name: 'loctek-commit', file: 'references/rules.md' } },
        new AbortController().signal,
        8192,
      )
      expect(auxRes.status).toBe('success')
      expect(auxRes.output).toContain('rule-A: always validate intent')

      const escapeRes = await registry.execute(
        { id: 's3', name: 'read_skill', arguments: { name: 'loctek-commit', file: '../outside.txt' } },
        new AbortController().signal,
        8192,
      )
      expect(escapeRes.status).toBe('error')
      expect(escapeRes.output).toBe('path_denied')

      const missingRes = await registry.execute(
        { id: 's4', name: 'read_skill', arguments: { name: 'nonexistent-skill' } },
        new AbortController().signal,
        8192,
      )
      expect(missingRes.status).toBe('error')
      expect(missingRes.output).toContain('skill_not_found')
      expect(missingRes.output).toContain('loctek-commit')
    } finally {
      await skillFiber.dispose()
      await regFiber.dispose()
    }
  })

  it('allows explicit read/write/list/glob on governance dirs (.changes/.cursor/.gitignore) while keeping .env/.git/.npmrc/keys denied and default glob noise-free', async () => {
    await mkdir(join(root, '.changes', 'intents'), { recursive: true })
    await mkdir(join(root, '.cursor', 'rules'), { recursive: true })
    await mkdir(join(root, '.git'), { recursive: true })
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, '.changes', 'config.yml'), 'version: 1\nproject: harnevo\n')
    await writeFile(join(root, '.changes', 'secret.key'), 'PRIVATE KEY')
    await writeFile(join(root, '.cursor', 'rules', 'loctek.mdc'), '# Loctek Rule\n')
    await writeFile(join(root, '.gitignore'), 'dist/\n')
    await writeFile(join(root, '.env'), 'API_KEY=secret\n')
    await writeFile(join(root, '.env.local'), 'API_KEY=secret2\n')
    await writeFile(join(root, '.npmrc'), '//registry/:_authToken=abc\n')
    await writeFile(join(root, '.git', 'config'), '[core]\n')
    await writeFile(join(root, 'src', 'index.ts'), 'export const ok = true\n')

    const ctxRoot = new Context()
    const regFiber = ctxRoot.use(ToolRegistry)
    const plugins = [
      ctxRoot.use(createReadFilePlugin({ workspaceRoot: root })),
      ctxRoot.use(createWriteFilePlugin({ workspaceRoot: root })),
      ctxRoot.use(createListDirPlugin({ workspaceRoot: root })),
      ctxRoot.use(createGlobPlugin({ workspaceRoot: root })),
    ]
    const registry = await regFiber
    await Promise.all(plugins)

    try {
      // 1. 允许显式读取与列举 .changes / .cursor / .gitignore
      const cfg = await registry.execute({ id: 'r1', name: 'read_file', arguments: { path: '.changes/config.yml' } }, new AbortController().signal, 4096)
      expect(cfg.status).toBe('success')
      expect(cfg.output).toContain('project: harnevo')

      const rule = await registry.execute({ id: 'r2', name: 'read_file', arguments: { path: '.cursor/rules/loctek.mdc' } }, new AbortController().signal, 4096)
      expect(rule.status).toBe('success')
      expect(rule.output).toContain('# Loctek Rule')

      const gitignore = await registry.execute({ id: 'r3', name: 'read_file', arguments: { path: '.gitignore' } }, new AbortController().signal, 4096)
      expect(gitignore.status).toBe('success')
      expect(gitignore.output).toContain('dist/')

      const listChanges = await registry.execute({ id: 'l1', name: 'list_dir', arguments: { path: '.changes' } }, new AbortController().signal, 4096)
      expect(listChanges.status).toBe('success')
      expect(listChanges.output).toContain('config.yml')
      expect(listChanges.output).toContain('intents/')

      // 2. 允许写入 .changes/intents/ 下的治理文档与公开 .env.example 模板
      const writeIntent = await registry.execute(
        { id: 'w1', name: 'write_file', arguments: { path: '.changes/intents/new-intent.md', content: '# Intent\n' } },
        new AbortController().signal,
        4096,
      )
      expect(writeIntent.status).toBe('success')
      expect(await readFile(join(root, '.changes', 'intents', 'new-intent.md'), 'utf8')).toBe('# Intent\n')

      const writeEnvExample = await registry.execute(
        { id: 'w2', name: 'write_file', arguments: { path: '.env.example', content: 'API_KEY=\n' } },
        new AbortController().signal,
        4096,
      )
      expect(writeEnvExample.status).toBe('success')
      const readEnvExample = await registry.execute(
        { id: 'r-env-ex', name: 'read_file', arguments: { path: '.env.example' } },
        new AbortController().signal,
        4096,
      )
      expect(readEnvExample.status).toBe('success')
      expect(readEnvExample.output).toContain('API_KEY=')

      // 3. 默认全库 glob 不被 .changes 刷屏；显式 dir=".changes" 可检索
      const rootGlob = await registry.execute({ id: 'g1', name: 'glob', arguments: { pattern: '**/*' } }, new AbortController().signal, 4096)
      expect(rootGlob.status).toBe('success')
      expect(rootGlob.output).toContain('src/index.ts')
      expect(rootGlob.output).not.toContain('.changes/config.yml')

      const changesGlob = await registry.execute({ id: 'g2', name: 'glob', arguments: { dir: '.changes', pattern: '**/*.md' } }, new AbortController().signal, 4096)
      expect(changesGlob.status).toBe('success')
      expect(changesGlob.output).toContain('.changes/intents/new-intent.md')

      // 4. 硬黑名单与密钥文件永远返回 path_denied（含 .env / .env.local / .env.production）
      await writeFile(join(root, '.env.production'), 'API_KEY=prod\n')
      for (const forbidden of ['.env', '.env.local', '.env.production', '.npmrc', '.git/config', '.changes/secret.key']) {
        const res = await registry.execute({ id: `deny-${forbidden}`, name: 'read_file', arguments: { path: forbidden } }, new AbortController().signal, 4096)
        expect(res.status).toBe('error')
        expect(res.output).toBe('path_denied')
      }
    } finally {
      await Promise.all(plugins.map(p => p.dispose()))
      await regFiber.dispose()
    }
  })

  it('wires discovered skills into createUnifiedRuntime system prompt and executes read_skill end-to-end', async () => {
    await mkdir(join(root, '.agents', 'skills', 'loctek-commit'), { recursive: true })
    await writeFile(
      join(root, '.agents', 'skills', 'loctek-commit', 'SKILL.md'),
      '---\nname: loctek-commit\ndescription: 语义提交工作流\n---\n# Commit Steps\n- generate intent\n',
    )

    let step = 0
    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      step += 1
      const body = JSON.parse(String(init?.body)) as Record<string, any>
      if (step === 1) {
        expect(body.messages[0].content).toContain('<available_skills>')
        expect(body.messages[0].content).toContain('- loctek-commit: 语义提交工作流')
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [{ id: 'tc-skill', type: 'function', function: { name: 'read_skill', arguments: JSON.stringify({ name: 'loctek-commit' }) } }],
                },
              },
            ],
            usage: { prompt_tokens: 80, completion_tokens: 20 },
          }),
        )
      }
      expect(body.messages.at(-1).content).toContain('# Commit Steps')
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '已加载 loctek-commit 技能。' } }],
          usage: { prompt_tokens: 120, completion_tokens: 20 },
        }),
      )
    })

    const app = await createUnifiedRuntime({
      workspaceRoot: root,
      permissionMode: 'ask',
      model: {
        baseUrl: 'https://fixture.invalid/v1',
        apiKey: 'sk-test-key',
        modelId: 'fixture-model',
        reasoningEffort: 'high',
        fetch: transport,
      },
    })
    runtimes.push(app)

    expect(app.skills).toEqual([{ name: 'loctek-commit', description: '语义提交工作流', source: 'project' }])
    expect(app.toolNames).toContain('read_skill')

    const res = await app.run('使用 loctek-commit 技能')
    expect(res.stopReason).toBe('completed')
    expect(res.output).toContain('loctek-commit')
  })
})
