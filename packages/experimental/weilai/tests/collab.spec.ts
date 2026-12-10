import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { autoAssignCollabRoles, buildCollabPrompt, weilaiCollabConfigSchema, WeilaiCollabManager } from '../src/collab.ts'
import type { WeilaiCollabConfig, WeilaiCollabRole, WeilaiGroupSummary } from '../src/types.ts'

const section = 'subagent-model-selection-settings'
const builtinIds = ['frontend', 'backend', 'researcher', 'reviewer']
const role = (id: string): WeilaiCollabRole => ({ id, name: id, description: `Work on ${id}.`, enabled: true })
const group = (provider: string, ...models: string[]): WeilaiGroupSummary => ({ provider, displayName: provider, models })
const config = (roles: WeilaiCollabRole[] = []): WeilaiCollabConfig => ({ enabled: true, autoTeamMode: false, roles })

async function fixture(withSettings = false) {
  const directory = await mkdtemp(join(tmpdir(), 'weilai-collab-'))
  const file = join(directory, 'weilai-collab.json')
  const ctx = new Context()
  const update = vi.fn<Context['settings']['update']>().mockResolvedValue(undefined)
  if (withSettings) ctx.provide('settings', { update } satisfies Pick<Context['settings'], 'update'>)
  const manager = new WeilaiCollabManager(ctx, file)
  onTestFinished(async () => {
    await manager.dispose()
    await ctx.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  return { ctx, directory, file, manager, update }
}

describe('WeiLai specialist assignment', () => {
  it('ranks model families across groups and keeps the exact provider of each match', () => {
    const routes = [
      group('weilai-key-1', 'claude-sonnet-4-6', 'gpt-5', 'deepseek-v4.1-pro', 'grok-4'),
      group('weilai-key-2', 'gemini-3.1-pro', 'gpt-6', 'deepseek-v4.1-flash'),
      group('weilai-key-3', 'gemini-3.1-pro', 'gpt-6', 'deepseek-v4.1-flash'),
    ]
    const roles = builtinIds.map(role)
    expect(autoAssignCollabRoles(roles, routes)).toEqual([
      { ...roles[0], provider: 'weilai-key-2', model: 'gemini-3.1-pro' },
      { ...roles[1], provider: 'weilai-key-2', model: 'gpt-6' },
      { ...roles[2], provider: 'weilai-key-2', model: 'deepseek-v4.1-flash' },
      { ...roles[3], provider: 'weilai-key-2', model: 'gpt-6' },
    ])
    expect(roles).toEqual(builtinIds.map(role))
  })

  it.each([
    ['frontend', ['gpt-6', 'glm-5', 'claude-opus-5'], 'claude-opus-5'],
    ['frontend', ['gpt-6', 'glm-5'], 'glm-5'],
    ['backend', ['glm-5', 'deepseek-v4-pro', 'claude-opus-5', 'codex-next'], 'codex-next'],
    ['backend', ['glm-5', 'deepseek-v4-pro'], 'deepseek-v4-pro'],
    ['researcher', ['qwen3', 'gemini-2.5-flash', 'grok-4'], 'grok-4'],
    ['researcher', ['qwen3', 'gemini-2.5-flash'], 'gemini-2.5-flash'],
    ['researcher', ['custom', 'qwen3'], 'qwen3'],
    ['reviewer', ['deepseek-v4.1-pro', 'claude-opus-5'], 'claude-opus-5'],
    ['reviewer', ['custom', 'deepseek-v4.1-pro'], 'deepseek-v4.1-pro'],
  ] as const)('chooses %s fallback %s → %s', (id, models, expected) => {
    expect(autoAssignCollabRoles([role(id)], [group('weilai-apikey', ...models)])).toMatchObject([{ model: expected }])
  })

  it('falls back in catalog order and clears stale custom bindings without changing valid ones', () => {
    const routes = [group('weilai-empty'), group('weilai-active', 'custom', 'another')]
    const valid = { ...role('custom'), provider: 'weilai-active', model: 'another', reasoningEffort: 'high', enabled: false }
    const stale = { ...valid, ...role('stale_role'), enabled: false, provider: 'weilai-stale' }
    const [builtin, custom, missing] = autoAssignCollabRoles([role('reviewer'), valid, stale], routes)
    expect(builtin).toMatchObject({ provider: 'weilai-active', model: 'custom' })
    expect(custom).toEqual(valid)
    expect(missing).toEqual({ ...role('stale_role'), enabled: false })
    expect(autoAssignCollabRoles([valid], [])).toEqual([{ ...role('custom'), enabled: false }])
  })
})

describe('WeiLai collaboration prompt and validation', () => {
  it('renders a lead workflow with exact route arguments, inheritance, and opt-in automatic delegation', () => {
    const roles = [
      { ...role('frontend'), name: '前端与 UI 专家', provider: 'weilai-apikey', model: 'gemini-3', reasoningEffort: 'high' },
      { ...role('missing_route'), provider: 'weilai-apikey', model: 'gone' },
      { ...role('reviewer'), enabled: false },
    ]
    const preferences = config(roles)
    const routes = [group('weilai-apikey', 'gemini-3')]
    expect(buildCollabPrompt({ ...preferences, enabled: false }, routes)).toBe('')
    const prompt = buildCollabPrompt(preferences, routes)
    expect(prompt).toContain('when the user requests collaboration.')
    expect(prompt).toContain('前端与 UI 专家')
    expect(prompt).toContain('Work on frontend.')
    expect(prompt).toContain('"name":"frontend"')
    expect(prompt).toContain('"provider":"weilai-apikey","model":"gemini-3","reasoning_effort":"high"')
    expect(prompt).toContain('(inherit current model)')
    expect(prompt).not.toMatch(/"name":"missing_route"|reviewer|"model":"gone"/)
    expect(prompt).toMatch(/non-overlapping file ownership.*parallel/)
    expect(prompt).toMatch(/list_agents.*send_message.*wait_agent.*Verify/)
    expect(buildCollabPrompt({ ...preferences, autoTeamMode: true }, routes)).toContain('When you are the lead, delegate independent work on non-trivial tasks.')
  })

  it('admits the role id grammar and rejects duplicate ids, oversized lists, and invalid field types', () => {
    const roles = [role('role_a-1'), role(`a${'0'.repeat(31)}`)]
    expect(weilaiCollabConfigSchema.safeParse(config(roles)).success).toBe(true)
    for (const invalid of [
      config([role('Role')]), config([role('1role')]), config([role(`a${'0'.repeat(32)}`)]),
      config([role('duplicate'), role('duplicate')]), config(Array.from({ length: 13 }, (_, index) => role(`role${index}`))),
      { ...config(), autoTeamMode: 'yes' },
    ]) {
      expect(weilaiCollabConfigSchema.safeParse(invalid).success).toBe(false)
    }
  })
})

describe('WeiLai collaboration state', () => {
  it('starts with four specialists and restores the owner document without Settings', async () => {
    const { ctx, directory, file, manager } = await fixture()
    const initial = await manager.getState()
    expect(initial.config).toMatchObject({ enabled: false, autoTeamMode: false })
    expect(initial.config.roles.map(({ id, enabled }) => [id, enabled])).toEqual(builtinIds.map(id => [id, true]))
    expect(initial.availableRoutes).toEqual([])
    const changed = vi.fn()
    ctx.on('system-prompt/change', changed)
    const preferences = { ...initial.config, enabled: true, autoTeamMode: true }
    await manager.save(preferences)
    expect(changed).toHaveBeenCalledOnce()
    expect(await readFile(file, 'utf8')).toBe(`${JSON.stringify(preferences)}\n`)
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(await readdir(directory)).toEqual(['weilai-collab.json'])

    const restored = new WeilaiCollabManager(ctx, file)
    const loaded = await restored.getState()
    expect(loaded.config).toEqual(preferences)
    loaded.config.roles.length = 0
    expect((await restored.getState()).config.roles).toHaveLength(4)
  })

  it('syncs unique active and explicit routes and disables only its managed selection', async () => {
    const { manager, update } = await fixture(true)
    const routes = [group('weilai-apikey', 'gpt-6', 'gpt-6', 'deepseek-v4-pro')]
    await manager.syncWithRoutes(routes)
    expect(update).not.toHaveBeenCalled()
    const preferences = config([
      { ...role('backend'), provider: 'weilai-apikey', model: 'gpt-6' },
      { ...role('other'), provider: 'extra', model: 'external' },
      { ...role('partial'), provider: 'extra' },
    ])
    await manager.save(preferences)
    expect(update).toHaveBeenLastCalledWith(section, { enabled: true, allowedModels: [
      { provider: 'weilai-apikey', model: 'gpt-6' },
      { provider: 'weilai-apikey', model: 'deepseek-v4-pro' },
      { provider: 'extra', model: 'external' },
    ] })
    await manager.syncWithRoutes([group('weilai-key-2', 'gpt-6')])
    expect(update).toHaveBeenLastCalledWith(section, { enabled: true, allowedModels: [
      { provider: 'weilai-key-2', model: 'gpt-6' },
      { provider: 'weilai-apikey', model: 'gpt-6' },
      { provider: 'extra', model: 'external' },
    ] })
    await manager.save({ ...preferences, enabled: false })
    expect(update).toHaveBeenLastCalledWith(section, { enabled: false })
    await manager.syncWithRoutes([])
    expect(update).toHaveBeenCalledTimes(3)
  })

  it('serializes auto-assignment with route refresh and disables a managed empty catalog', async () => {
    const { file, manager, update } = await fixture(true)
    await manager.save(config([role('backend')]))
    expect(update).not.toHaveBeenCalled()
    const refresh = manager.syncWithRoutes([group('weilai-key-2', 'gpt-6')])
    const assigned = manager.autoAssign()
    await refresh
    const state = await assigned
    expect(state.config.roles).toMatchObject([{ id: 'backend', provider: 'weilai-key-2', model: 'gpt-6' }])
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(state.config)
    await manager.save(config([role('backend')]))
    await manager.syncWithRoutes([])
    expect(update).toHaveBeenLastCalledWith(section, { enabled: false })
  })

  it('keeps the last committed state on a failed atomic write and allows a retry', async () => {
    const { ctx, directory, file, manager, update } = await fixture(true)
    const before = await manager.getState()
    const changed = vi.fn()
    ctx.on('system-prompt/change', changed)
    await mkdir(file)
    await expect(manager.save(config())).rejects.toMatchObject({ code: 'WEILAI_COLLAB_WRITE' })
    expect(await manager.getState()).toEqual(before)
    expect(await readdir(directory)).toEqual(['weilai-collab.json'])
    expect(update).not.toHaveBeenCalled()
    expect(changed).not.toHaveBeenCalled()
    await rm(file, { recursive: true })
    expect((await manager.save(config())).config.enabled).toBe(true)
  })

  it('keeps the committed document and reports a settings failure that a later refresh can retry', async () => {
    const { file, manager, update } = await fixture(true)
    const routes = [group('weilai-apikey', 'gpt-6')]
    await manager.syncWithRoutes(routes)
    update.mockRejectedValueOnce(new Error('settings fixture rejection'))
    await expect(manager.save(config())).rejects.toMatchObject({ code: 'WEILAI_COLLAB_SYNC' })
    expect((await manager.getState()).config).toEqual(config())
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(config())
    await manager.syncWithRoutes(routes)
    expect(update).toHaveBeenLastCalledWith(section, {
      enabled: true, allowedModels: [{ provider: 'weilai-apikey', model: 'gpt-6' }],
    })
  })

  it('reports invalid persisted preferences without replacing them', async () => {
    const { ctx, directory, file } = await fixture()
    const malformed = '{"enabled":true,"autoTeamMode":"invalid","roles":[]}'
    const invalidFile = join(directory, 'invalid-collab.json')
    await writeFile(invalidFile, malformed)
    const manager = new WeilaiCollabManager(ctx, invalidFile)
    await expect(manager.getState()).rejects.toMatchObject({ code: 'WEILAI_COLLAB_READ' })
    await expect(manager.save(config())).rejects.toMatchObject({ code: 'WEILAI_COLLAB_READ' })
    expect(await readFile(invalidFile, 'utf8')).toBe(malformed)
    await expect(readFile(file, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
