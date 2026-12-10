/** Register one PiAi-backed chat route for each usable WeiLai group. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import type { AdapterRegistrationHandle } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai'
import type { PiAiModelProfile, PiAiProviderProfile, ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { InMemoryCredentialStore } from '@earendil-works/pi-ai'
import { WeilaiError } from './errors.ts'
import { fetchWeilaiGatewayModels, fetchWeilaiModelPlaza, getUsableWeilaiKeys, isWeilaiImageModelId, isWeilaiImageOnlyGroup, resolveWeilaiModelSpecs } from './sub2api.ts'
import { normalizeWeilaiBaseUrl, WEILAI_ROUTE_PREFIX, WEILAI_SITE_NAME } from './types.ts'
import type { WeilaiGroupSummary, WeilaiModel, WeilaiModelPlazaGroup, WeilaiModelSelection, WeilaiSecretKey, WeilaiStoredConfig } from './types.ts'

interface ChatRoute extends WeilaiGroupSummary {
  apiKey: string
  profile: ResolvedPiAiProviderProfile
}

/** A resolved catalog ready for one registry replacement. */
export interface WeilaiRouteCatalog {
  readonly routes: readonly ChatRoute[]
  readonly profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile>
}

function findGroup(key: WeilaiSecretKey, groups: readonly WeilaiModelPlazaGroup[]): WeilaiModelPlazaGroup | undefined {
  const id = key.groupId ?? key.group?.id
  const name = key.groupName ?? key.group?.name
  return groups.find(group => group.id === id) ?? groups.find(group => group.name === name)
}

function mergeModels(allowed: WeilaiModel[], known: WeilaiModel[], platform?: string): WeilaiModel[] {
  const catalog = new Map<string, WeilaiModel>()
  for (const model of known) {
    const contextWindow = model.contextWindow ?? catalog.get(model.id)?.contextWindow
    catalog.set(model.id, { ...model, contextWindow })
  }
  return allowed.map((model) => {
    const metadata = catalog.get(model.id)
    return {
      ...model, name: metadata?.name ?? model.name, platform: metadata?.platform ?? model.platform ?? platform,
      contextWindow: model.contextWindow ?? metadata?.contextWindow,
    }
  })
}

function resolveRouteProfile(
  provider: string, displayName: string, baseUrl: string, models: ReadonlyMap<string, PiAiModelProfile>, anthropic: boolean,
): ResolvedPiAiProviderProfile {
  const claude = [...models.values()].filter(model => anthropic && /^claude-/i.test(model.id))
  const claudeIds = new Set(claude.map(model => model.id))
  const completions = [...models.values()].filter(model => !claudeIds.has(model.id))
  const resolve = (api: string, baseURL: string, models: PiAiModelProfile[]): ResolvedPiAiProviderProfile => {
    const profile: PiAiProviderProfile = { api, baseURL, displayName, models }
    const result = resolveProfiles({ [provider]: profile }).get(provider)
    if (result === undefined) throw new Error('WeiLai model provider resolution returned no profile')
    return result
  }
  if (claude.length === 0) return resolve('openai-completions', `${baseUrl}/v1`, completions)
  const messages = resolve('anthropic-messages', baseUrl, claude)
  if (completions.length === 0) return messages

  const openai = resolve('openai-completions', `${baseUrl}/v1`, completions)
  const messagesProvider = messages.piProvider
  const completionsProvider = openai.piProvider
  if (messagesProvider === undefined || completionsProvider === undefined) {
    throw new Error('WeiLai model provider resolution returned no implementation')
  }
  const combined = new Map([...messagesProvider.getModels(), ...completionsProvider.getModels()].map(model => [model.id, model]))
  const modelOrder = [...models.keys()].flatMap((id) => {
    const model = combined.get(id)
    return model === undefined ? [] : [model]
  })
  const dispatch = (id: string) => claudeIds.has(id) ? messagesProvider : completionsProvider
  return {
    ...openai,
    configuredMaxTokens: new Map([...messages.configuredMaxTokens, ...openai.configuredMaxTokens]),
    piProvider: {
      ...completionsProvider,
      getModels: () => modelOrder,
      stream: (model, context, options) => dispatch(model.id).stream(model, context, options),
      streamSimple: (model, context, options) => dispatch(model.id).streamSimple(model, context, options),
    },
  }
}

function makeRoute(
  provider: string, displayName: string, apiKey: string, baseUrl: string, models: WeilaiModel[],
  platform?: string, keyId?: WeilaiGroupSummary['keyId'],
): ChatRoute | undefined {
  const anthropic = platform?.toLowerCase() === 'anthropic'
  const chat = new Map<string, PiAiModelProfile>()
  for (const model of models) {
    if (isWeilaiImageModelId(model.id) || chat.has(model.id)) continue
    const { reasoning, ...specs } = resolveWeilaiModelSpecs(model.id, model.platform ?? platform, model.contextWindow)
    const deepseek = /^deepseek-/i.test(model.id)
    chat.set(model.id, {
      id: model.id, name: model.name ?? model.id, ...specs,
      reasoningEfforts: reasoning ? { off: null, low: 'low', medium: 'medium', high: 'high' } : false,
      ...reasoning && deepseek ? { compat: { thinkingFormat: 'deepseek' } } : {},
    })
  }
  if (chat.size === 0) return undefined
  const profile = resolveRouteProfile(provider, displayName, baseUrl, chat, anthropic)
  return { provider, displayName, apiKey, keyId, models: [...chat.keys()], profile }
}

async function plaza(config: WeilaiStoredConfig, fetchFn: typeof fetch): Promise<WeilaiModelPlazaGroup[]> {
  try {
    return await fetchWeilaiModelPlaza(config.baseUrl, fetchFn, config.mode === 'account' ? config.accessToken : undefined)
  } catch (error) {
    if (error instanceof WeilaiError && [401, 403, 404].includes(error.status)) return []
    throw error
  }
}

/**
 * Discover chat routes and resolve their pi-ai profiles.
 * @param config - sign-in and preferred account key.
 * @param fetchFn - Fetch implementation.
 * @returns complete candidate routes; discovery does not change the live registry.
 */
export async function discoverWeilaiRoutes(config: WeilaiStoredConfig, fetchFn: typeof fetch = fetch): Promise<WeilaiRouteCatalog> {
  const baseUrl = normalizeWeilaiBaseUrl(config.baseUrl)
  const groups = await plaza(config, fetchFn)
  const routes: ChatRoute[] = []
  if (config.mode === 'api_key') {
    const models = await fetchWeilaiGatewayModels(baseUrl, config.apiKey, fetchFn)
    const route = makeRoute(`${WEILAI_ROUTE_PREFIX}apikey`, WEILAI_SITE_NAME, config.apiKey, baseUrl,
      mergeModels(models, groups.flatMap(group => group.models)))
    if (route !== undefined) routes.push(route)
  } else {
    const ordered = getUsableWeilaiKeys(config.keys)
    const preferred = ordered.findIndex(key => key.id === config.defaultChatKeyId)
    if (preferred > 0) ordered.unshift(...ordered.splice(preferred, 1))
    const seen = new Set<string>()
    for (const key of ordered) {
      const exact = findGroup(key, groups)
      const groupName = key.groupName ?? key.group?.name ?? exact?.name
      const label = groupName ?? key.name
      if ((groupName !== undefined && seen.has(groupName)) || isWeilaiImageOnlyGroup(label)) continue
      const platform = key.platform ?? key.group?.platform ?? exact?.platform
      const fallback = groups.find(group => group.platform === platform && group.models.length > 0)
      const known = (exact ?? fallback)?.models ?? []
      let models = known
      if (platform?.toLowerCase() === 'anthropic' || exact === undefined || known.length === 0) {
        try {
          const advertised = await fetchWeilaiGatewayModels(baseUrl, key.key, fetchFn)
          models = advertised.length > 0 ? mergeModels(advertised, known, platform) : known
        } catch (error) {
          if (!(error instanceof WeilaiError)) throw error
          if ([401, 403, 429].includes(error.status)) continue
          if (known.length === 0 || error.status !== 404) throw error
        }
      }
      const route = makeRoute(`${WEILAI_ROUTE_PREFIX}key-${key.id}`, label, key.key, baseUrl, models, platform, key.id)
      if (route === undefined) continue
      if (groupName !== undefined) seen.add(groupName)
      routes.push(route)
    }
  }
  const profiles = new Map(routes.map(route => [route.provider, route.profile]))
  return { routes, profiles }
}

/** Own the current chat catalog and the LLM registry registration. */
export class WeilaiLlmRouteManager {
  private catalog: WeilaiRouteCatalog | undefined
  private registration: AdapterRegistrationHandle | undefined
  private readonly adapter = new PiAiAdapter({
    profiles: () => this.catalog?.profiles ?? new Map(),
    resolveApiKey: (provider) => {
      const apiKey = this.catalog?.routes.find(route => route.provider === provider)?.apiKey
      if (apiKey === undefined) throw new WeilaiError('Sign in to WeiLai to use this route.', 'WEILAI_ROUTE_KEY_REQUIRED', 401)
      return Promise.resolve(apiKey)
    },
    auth: {
      credentials: new InMemoryCredentialStore(),
      authContext: { env: () => Promise.resolve(undefined), fileExists: () => Promise.resolve(false) },
    },
    resolveAttachments: () => this.ctx.get('attachments'),
  })

  constructor(private readonly ctx: Context) {}

  /**
   * Replace the chat catalog and publish it to selectors.
   * @param next - complete candidate, or undefined to remove every route.
   * @throws LlmError when another plugin owns a candidate route.
   */
  replace(next: WeilaiRouteCatalog | undefined): void {
    const previous = this.catalog
    const providers = next?.routes.map(route => route.provider) ?? []
    this.catalog = next
    try {
      if (this.registration !== undefined) this.registration.replace(providers)
      else if (providers.length > 0) this.registration = this.ctx.llm.registerAdapter(providers, this.adapter)
    } catch (error) {
      this.catalog = previous
      throw error
    }
  }

  /**
   * Read public group metadata without credentials.
   * @returns active routes in preference order.
   */
  getGroups(): WeilaiGroupSummary[] {
    return this.catalog?.routes.map(({ provider, displayName, keyId, models }) => ({
      provider, displayName, keyId, models: [...models],
    })) ?? []
  }

  /**
   * Read the preferred chat group and the first model it advertises.
   * @returns model selection, or undefined when there are no chat models.
   */
  getDefaultSelection(): WeilaiModelSelection | undefined {
    const first = this.catalog?.routes[0]
    const model = first?.models[0]
    return first !== undefined && model !== undefined ? { provider: first.provider, model } : undefined
  }

  /** Release the registration and its credential references. */
  dispose(): void {
    this.catalog = undefined
    this.registration?.()
    this.registration = undefined
  }
}
