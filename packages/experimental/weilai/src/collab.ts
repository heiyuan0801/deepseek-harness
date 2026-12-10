/** Persist WeiLai specialist preferences and publish subagent route and prompt updates. */
import { readFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { z } from 'zod'
import { WeilaiError } from './errors.ts'
import { writeWeilaiJsonFile } from './store.ts'
import { WEILAI_ROUTE_PREFIX } from './types.ts'
import type { WeilaiCollabConfig, WeilaiCollabRole, WeilaiCollabStateResponse, WeilaiGroupSummary, WeilaiModelSelection } from './types.ts'

const optionalChoice = z.string().trim().min(1).optional()
const roleSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/u),
  name: z.string().trim().min(1),
  description: z.string().trim(),
  enabled: z.boolean(),
  provider: optionalChoice,
  model: optionalChoice,
  reasoningEffort: optionalChoice,
})

/** Shared validation for the owner HTTP payload and the persisted collaboration file. */
export const weilaiCollabConfigSchema = z.object({
  enabled: z.boolean(),
  autoTeamMode: z.boolean(),
  roles: z.array(roleSchema).max(12).refine(roles => new Set(roles.map(role => role.id)).size === roles.length, 'Role ids must be unique'),
})

const starterRoles: readonly WeilaiCollabRole[] = [
  {
    id: 'frontend', name: '前端与 UI 专家', enabled: true,
    description: 'Responsible for UI layout, styling, React components, interaction polish, and visual fidelity.',
  },
  {
    id: 'backend', name: '后端与架构专家', enabled: true,
    description: 'Responsible for API design, data modeling, business logic, security, and unit tests.',
  },
  {
    id: 'researcher', name: '快速探索与调研', enabled: true,
    description: 'Responsible for codebase exploration, dependency analysis, documentation lookup, and summarizing findings.',
  },
  {
    id: 'reviewer', name: '代码审查与测试', enabled: true,
    description: 'Responsible for reviewing diffs, catching edge cases, verifying tests, and checking regressions.',
  },
]
const gpt6 = /^gpt-6/i
const gpt5 = /^gpt-5/i
const claude = /^claude-/i
const gemini = /^gemini-/i
const glm = /^glm-/i
const deepseekPro = /^deepseek-v4(?:\.\d+)?-pro\b/i
const rolePreferences: ReadonlyMap<string, readonly RegExp[]> = new Map([
  ['frontend', [gemini, claude, glm, /^gpt-/i]],
  ['backend', [gpt6, gpt5, /^codex-/i, claude, deepseekPro, glm]],
  ['researcher', [/^deepseek-(?:v4(?:\.\d+)?-)?flash\b/i, /^grok-/i, gemini, /^qwen/i]],
  ['reviewer', [gpt6, gpt5, claude, deepseekPro]],
])
const settingsSection = 'subagent-model-selection-settings'

function groupModels(groups: readonly WeilaiGroupSummary[]): WeilaiModelSelection[] {
  return groups.flatMap(({ provider, models }) => models.map(model => ({ provider, model })))
}

function configuredRoute({ provider, model }: WeilaiCollabRole): WeilaiModelSelection | undefined {
  if (provider !== undefined && model !== undefined) return { provider, model }
  return undefined
}

function routeKey({ provider, model }: WeilaiModelSelection): string {
  return JSON.stringify([provider, model])
}

function bestRoute(routes: readonly WeilaiModelSelection[], preferences: readonly RegExp[]): WeilaiModelSelection | undefined {
  for (const pattern of preferences) {
    const match = routes.find(({ model }) => pattern.test(model))
    if (match !== undefined) return match
  }
  return routes[0]
}

/**
 * Assign starter roles by model family, breaking ties in catalog order.
 * @param roles - owner preferences, including disabled and custom roles.
 * @param availableRoutes - active WeiLai routes in preference order.
 * @returns updated role records; custom bindings survive only while their exact route is active.
 */
export function autoAssignCollabRoles(
  roles: readonly WeilaiCollabRole[], availableRoutes: readonly WeilaiGroupSummary[],
): WeilaiCollabRole[] {
  const routes = groupModels(availableRoutes)
  const active = new Set(routes.map(routeKey))
  return roles.map((role) => {
    const preferences = rolePreferences.get(role.id)
    const current = configuredRoute(role)
    const binding = preferences === undefined ? current : bestRoute(routes, preferences)
    if (binding !== undefined && active.has(routeKey(binding))) return { ...role, ...binding }
    const { provider: _provider, model: _model, reasoningEffort: _effort, ...unbound } = role
    return unbound
  })
}

/**
 * Render the lead's specialist assignments and delegation workflow.
 * @param config - committed collaboration preferences.
 * @param availableRoutes - active WeiLai routes; obsolete WeiLai bindings inherit the current model until restored or reassigned.
 * @returns system section text, empty when collaboration is disabled.
 */
export function buildCollabPrompt(config: WeilaiCollabConfig, availableRoutes: readonly WeilaiGroupSummary[]): string {
  if (!config.enabled) return ''
  const roles = config.roles.filter(role => role.enabled)
  if (roles.length === 0) return 'Multi-model collaboration\nNo specialists are enabled.'
  const active = new Set(groupModels(availableRoutes).map(routeKey))
  const assignments = roles.map((role) => {
    const route = configuredRoute(role)
    const usable = route !== undefined && (!route.provider.startsWith(WEILAI_ROUTE_PREFIX) || active.has(routeKey(route)))
    const name = role.id === 'lead' || role.id.includes('_') ? undefined : role.id
    const fields = {
      name,
      description: '<short task title>',
      prompt: '<objective, file ownership, and checks>',
      ...usable && { ...route, reasoning_effort: role.reasoningEffort },
    }
    const inheritance = usable ? '' : ' (inherit current model)'
    return `- ${role.id} · ${JSON.stringify(role.name)}: ${JSON.stringify(role.description)}${inheritance}. subagent(${JSON.stringify(fields)})`
  })
  const when = config.autoTeamMode
    ? 'When you are the lead, delegate independent work on non-trivial tasks.'
    : 'When you are the lead, delegate independent work on non-trivial tasks when the user requests collaboration.'
  return [
    'Multi-model collaboration',
    when,
    'Give each specialist a clear objective and non-overlapping file ownership. Start independent specialists in parallel using the assignments below.',
    'Use list_agents to check assignments, send_message to coordinate or reuse an existing specialist, and wait_agent when you need results. Verify the work and synthesize the results before replying.',
    ...assignments,
  ].join('\n')
}

/** Own one Host's collaboration document, active routes, and subagent settings updates. */
export class WeilaiCollabManager {
  private config: WeilaiCollabConfig = { enabled: false, autoTeamMode: false, roles: starterRoles.map(role => ({ ...role })) }
  private availableRoutes: WeilaiGroupSummary[] = []
  private readonly ready: Promise<void>
  private queue = Promise.resolve()
  private ownsSelection = false

  constructor(private readonly ctx: Context, private readonly file = dshHomePath('weilai-collab.json')) {
    this.ready = this.enqueue(async () => {
      try {
        const value: unknown = JSON.parse(await readFile(this.file, 'utf8'))
        this.config = weilaiCollabConfigSchema.parse(value)
      } catch (cause) {
        if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') return
        throw new WeilaiError('Could not read WeiLai collaboration settings. Check the collaboration file and restart.', 'WEILAI_COLLAB_READ', 500, { cause })
      }
    })
    ctx.inject(['systemPrompt'], (scope) => {
      scope.effect(() => scope.systemPrompt.section({
        name: 'weilai-multi-model-collab',
        order: 350,
        interpolate: false,
        text: ({ session }) => {
          if ((session?.header.delegationDepth ?? 0) > 0) return ''
          return buildCollabPrompt(this.config, this.availableRoutes)
        },
      }), 'weilai: collaboration prompt')
    })
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation)
    this.queue = next.then(() => {}, () => {})
    return next
  }

  private state(): WeilaiCollabStateResponse {
    return structuredClone({ config: this.config, availableRoutes: this.availableRoutes })
  }

  /**
   * Read collaboration state after the stored document has loaded.
   * @returns detached owner preferences and route metadata.
   */
  async getState(): Promise<WeilaiCollabStateResponse> {
    await this.ready
    return this.state()
  }

  /**
   * Sync the allowlist after auth commits a complete catalog or signs out.
   * @param groups - active chat routes, with an empty list on sign-out.
   * @returns when selection settings and the prompt have caught up.
   */
  syncWithRoutes(groups: readonly WeilaiGroupSummary[]): Promise<void> {
    return this.enqueue(async () => {
      await this.ready
      const routes = structuredClone([...groups])
      try {
        await this.syncSelection(this.config, routes)
      } finally {
        this.availableRoutes = routes
        if (this.config.enabled) this.ctx.emit('system-prompt/change')
      }
    })
  }

  /**
   * Persist the complete owner preferences and refresh subagent selection.
   * @param config - validated owner preferences.
   * @returns committed preferences and the current catalog.
   * @throws WeilaiError if the document cannot be saved or the saved change cannot be synced to the profile.
   */
  save(config: WeilaiCollabConfig): Promise<WeilaiCollabStateResponse> {
    const next = structuredClone(config)
    return this.enqueue(async () => {
      await this.ready
      return this.commit(next)
    })
  }

  /**
   * Assign and save routes against the latest committed catalog.
   * @returns updated preferences and the catalog used to assign them.
   */
  autoAssign(): Promise<WeilaiCollabStateResponse> {
    return this.enqueue(async () => {
      await this.ready
      return this.commit({ ...this.config, roles: autoAssignCollabRoles(this.config.roles, this.availableRoutes) })
    })
  }

  /**
   * Wait for document and settings work accepted by the Host to settle.
   * @returns when queued operations finish.
   */
  async dispose(): Promise<void> {
    await this.queue
  }

  private async commit(config: WeilaiCollabConfig): Promise<WeilaiCollabStateResponse> {
    try {
      await writeWeilaiJsonFile(this.file, config)
    } catch (cause) {
      throw new WeilaiError('Could not save WeiLai collaboration settings. Check permissions on the Harness home.', 'WEILAI_COLLAB_WRITE', 500, { cause })
    }
    try {
      await this.syncSelection(config, this.availableRoutes, this.config.enabled && !config.enabled)
    } finally {
      this.config = config
      this.ctx.emit('system-prompt/change')
    }
    return this.state()
  }

  private async syncSelection(config: WeilaiCollabConfig, groups: readonly WeilaiGroupSummary[], disabling = false): Promise<void> {
    if (!config.enabled && !this.ownsSelection && !disabling) return
    const settings = this.ctx.get('settings')
    if (settings === undefined) return
    const routes = new Map(groupModels(groups).map(route => [routeKey(route), route]))
    for (const role of config.roles) {
      const route = configuredRoute(role)
      if (route !== undefined) routes.set(routeKey(route), route)
    }
    try {
      if (config.enabled && routes.size > 0) {
        await settings.update(settingsSection, { enabled: true, allowedModels: [...routes.values()] })
        this.ownsSelection = true
      } else if (this.ownsSelection || disabling) {
        this.ownsSelection = true
        await settings.update(settingsSection, { enabled: false })
        this.ownsSelection = false
      }
    } catch (cause) {
      throw new WeilaiError('Could not sync WeiLai collaboration with subagent model settings. Check the active profile and retry.', 'WEILAI_COLLAB_SYNC', 500, { cause })
    }
  }
}
