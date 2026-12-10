/** Serialize WeiLai sign-in, token rotation, key selection and catalog changes. */
import { randomUUID } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { WeilaiError } from './errors.ts'
import { discoverWeilaiRoutes, WeilaiLlmRouteManager } from './llm-routes.ts'
import type { WeilaiRouteCatalog } from './llm-routes.ts'
import {
  createWeilaiApiKey, fetchWeilaiCurrentUser, getUsableWeilaiKeys, isWeilaiImageOnlyGroup, listWeilaiApiKeys,
  loginWeilaiAccount, pickDefaultWeilaiKeys, refreshWeilaiJwt, registerWeilaiAccount, sendWeilaiVerifyCode, verifyWeilaiLogin2FA,
} from './sub2api.ts'
import type { WeilaiAccountLoginSuccess } from './sub2api.ts'
import { toPublicWeilaiConfig, toPublicWeilaiKey, WeilaiAuthStore } from './store.ts'
import { normalizeWeilaiBaseUrl, WEILAI_ROUTE_PREFIX } from './types.ts'
import type {
  WeilaiAccountConfig, WeilaiAccountSignInResult, WeilaiApiKeyItem, WeilaiApiKeyLogin, WeilaiCreateKey, WeilaiGroupSummary,
  WeilaiKeyPreferences, WeilaiPreviousDefault, WeilaiRegisterAccountRequest, WeilaiSendVerifyCodeRequest, WeilaiSendVerifyCodeResult,
  WeilaiStatusResponse, WeilaiStoredConfig,
} from './types.ts'

function withDefaultKeys(config: WeilaiAccountConfig): WeilaiAccountConfig {
  const usable = getUsableWeilaiKeys(config.keys)
  const defaults = pickDefaultWeilaiKeys(usable)
  return {
    ...config,
    defaultChatKeyId: usable.find(key => key.id === config.defaultChatKeyId
      && !isWeilaiImageOnlyGroup(key.groupName ?? key.group?.name ?? key.name))?.id ?? defaults.chat?.id,
    defaultImageKeyId: usable.find(key => key.id === config.defaultImageKeyId)?.id ?? defaults.image?.id,
  }
}

/** Normalize owner input, reporting an actionable HTTP failure. */
function site(input?: string): string {
  try {
    return normalizeWeilaiBaseUrl(input)
  } catch (cause) {
    throw new WeilaiError('Enter a valid WeiLai site URL.', 'WEILAI_INVALID_URL', 400, { cause })
  }
}

/** Own one Host's sign-in, pending 2FA challenge, and route registrations. */
export class WeilaiAuth {
  private config: WeilaiStoredConfig | null = null
  private catalog: WeilaiRouteCatalog | undefined
  private queue = Promise.resolve()
  private pending: { baseUrl: string; handle: string; token: string } | undefined
  private error: WeilaiStatusResponse['error']
  private restoring = false
  private readonly routes: WeilaiLlmRouteManager

  constructor(
    private readonly ctx: Context,
    private readonly store: WeilaiAuthStore,
    private readonly fetchFn: typeof fetch,
    private readonly signal: AbortSignal,
    private readonly onRoutesChanged?: (groups: WeilaiGroupSummary[]) => Promise<void>,
  ) {
    this.routes = new WeilaiLlmRouteManager(ctx)
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(() => {
      this.signal.throwIfAborted()
      return run()
    })
    this.queue = next.then(() => {}, () => {})
    return next
  }

  private readonly report = (error: unknown): void => {
    if (this.signal.aborted) return
    this.error = error instanceof WeilaiError
      ? { code: error.code, message: error.message }
      : { code: 'WEILAI_HOST', message: 'WeiLai could not update its local state.' }
    this.ctx.logger.warn('weilai: %s', this.error.message)
  }

  private async notifyRoutesChanged(): Promise<void> {
    try {
      await this.onRoutesChanged?.(this.routes.getGroups())
    } catch (error) {
      this.report(error)
    }
  }

  private async publish(config: WeilaiStoredConfig): Promise<void> {
    const catalog = await discoverWeilaiRoutes(config, this.fetchFn)
    this.signal.throwIfAborted()
    const previous = this.config
    await this.store.write(config)
    try {
      this.signal.throwIfAborted()
      this.config = config
      this.routes.replace(catalog)
    } catch (error) {
      this.config = previous
      try {
        if (previous === null) await this.store.clear()
        else await this.store.write(previous)
      } catch (cause) {
        throw new WeilaiError('WeiLai could not restore the prior auth file. Sign in again before restarting.', 'WEILAI_STORE_WRITE', 500, { cause })
      }
      throw error
    }
    this.catalog = catalog
    this.error = undefined
    await this.notifyRoutesChanged()
  }

  private defaultBeforeLogin(): WeilaiPreviousDefault | undefined {
    const current = this.ctx.get('agentDefaultModel')?.currentSelection()
    if (current !== undefined && ['', 'deepseek-official', 'deepseek-account'].includes(current.provider)) return current
    return this.config?.previousDefault
  }

  private async updateDefault(signIn: boolean): Promise<void> {
    const settings = this.ctx.get('agentDefaultModel')
    const next = this.routes.getDefaultSelection()
    if (settings === undefined || next === undefined) return
    const current = settings.currentSelection()
    const defaultCanChange = signIn && ['', 'deepseek-official', 'deepseek-account'].includes(current.provider)
    const currentWasRemoved = current.provider.startsWith(WEILAI_ROUTE_PREFIX)
      && !this.catalog?.routes.some(route => route.provider === current.provider && route.models.includes(current.model))
    if (defaultCanChange || currentWasRemoved) await settings.saveSelection(next)
  }

  private async finishLogin(baseUrl: string, login: WeilaiAccountLoginSuccess): Promise<WeilaiStatusResponse> {
    const keys = await listWeilaiApiKeys(baseUrl, login.accessToken, this.fetchFn)
    if (keys.length === 0) {
      this.signal.throwIfAborted()
      keys.push(await createWeilaiApiKey(baseUrl, login.accessToken, { name: 'Default' }, this.fetchFn))
    }
    await this.publish(withDefaultKeys({
      mode: 'account', baseUrl, previousDefault: this.defaultBeforeLogin(), accessToken: login.accessToken, refreshToken: login.refreshToken, user: login.user, keys,
    }))
    await this.updateDefault(true).catch(this.report)
    return this.status()
  }

  private requiredAccount(): WeilaiAccountConfig {
    if (this.config?.mode !== 'account') {
      throw new WeilaiError('Sign in to a WeiLai account to manage API keys.', 'WEILAI_ACCOUNT_REQUIRED', 401)
    }
    return this.config
  }

  private async withAccount<T>(
    operation: (account: WeilaiAccountConfig) => Promise<T>,
  ): Promise<T> {
    const account = this.requiredAccount()
    try {
      return await operation(account)
    } catch (error) {
      if (!(error instanceof WeilaiError) || error.status !== 401 || account.refreshToken === undefined) throw error
    }
    const renewed = await refreshWeilaiJwt(account.baseUrl, account.refreshToken, this.fetchFn)
    const updated = { ...account, accessToken: renewed.accessToken, refreshToken: renewed.refreshToken ?? account.refreshToken }
    // Rotation can invalidate the old refresh token even when the retried operation fails.
    this.config = updated
    await this.store.write(updated)
    return operation(updated)
  }

  private async refreshCurrent(): Promise<void> {
    if (this.config === null) return
    if (this.config.mode === 'api_key') {
      await this.publish(this.config)
    } else {
      const next = await this.withAccount(async (account) => {
        const [user, keys] = await Promise.allSettled([
          fetchWeilaiCurrentUser(account.baseUrl, account.accessToken, this.fetchFn),
          listWeilaiApiKeys(account.baseUrl, account.accessToken, this.fetchFn),
        ])
        if (user.status === 'rejected') throw user.reason
        if (keys.status === 'rejected') throw keys.reason
        return withDefaultKeys({ ...account, user: user.value, keys: keys.value })
      })
      await this.publish(next)
    }
    await this.updateDefault(false).catch(this.report)
  }

  /**
   * Restore saved sign-in in the background, then refresh account data and models.
   * @returns when the initial restore finishes; failures appear in status.
   */
  async restore(): Promise<void> {
    this.restoring = true
    await this.enqueue(async () => {
      this.config = await this.store.read()
      if (this.config === null) return this.notifyRoutesChanged()
      try {
        await this.refreshCurrent()
      } catch (error) {
        this.signal.throwIfAborted()
        const catalog = await discoverWeilaiRoutes(this.config, this.fetchFn)
        this.signal.throwIfAborted()
        this.routes.replace(catalog)
        this.catalog = catalog
        await this.notifyRoutesChanged()
        this.report(error)
      }
    }).catch(this.report).finally(() => { this.restoring = false })
  }

  /**
   * Read the credential record for a Host image operation.
   * @returns current sign-in or null.
   */
  getConfig(): WeilaiStoredConfig | null {
    return this.config
  }

  /**
   * Read sign-in and model availability for the owner.
   * @returns masked status.
   */
  status(): WeilaiStatusResponse {
    return {
      config: this.config && toPublicWeilaiConfig(this.config), groups: this.routes.getGroups(),
      defaultSelection: this.routes.getDefaultSelection(), error: this.error,
      ...this.restoring && { restoring: true },
    }
  }

  /**
   * Send a registration code without changing the current sign-in.
   * @param params - site URL and email address.
   * @returns delivery message and resend delay in seconds.
   */
  async sendVerifyCode(params: WeilaiSendVerifyCodeRequest): Promise<WeilaiSendVerifyCodeResult> {
    this.signal.throwIfAborted()
    return sendWeilaiVerifyCode(site(params.baseUrl), params.email, this.fetchFn)
  }

  /**
   * Create an upstream account and sign in with its issued credentials.
   * @param params - site URL, account credentials, and optional registration codes.
   * @returns committed sign-in status.
   * @throws WeilaiError on registration or local setup failure. An account already created upstream remains available for sign-in.
   */
  registerAccount(params: WeilaiRegisterAccountRequest): Promise<WeilaiStatusResponse> {
    return this.enqueue(async () => {
      this.pending = undefined
      const baseUrl = site(params.baseUrl)
      const login = await registerWeilaiAccount(baseUrl, params, this.fetchFn)
      return this.finishLogin(baseUrl, login)
    })
  }

  /**
   * Start account sign-in.
   * @param params - site URL, email, and password.
   * @returns committed sign-in status or an opaque handle for 2FA.
   */
  signInAccount(params: { baseUrl?: string | undefined; email: string; password: string }): Promise<WeilaiAccountSignInResult> {
    return this.enqueue(async () => {
      this.pending = undefined
      const baseUrl = site(params.baseUrl)
      const login = await loginWeilaiAccount(baseUrl, { email: params.email, password: params.password }, this.fetchFn)
      if (!login.requires2FA) return this.finishLogin(baseUrl, login)
      const handle = randomUUID()
      this.pending = { baseUrl, handle, token: login.tempToken }
      return { requires2FA: true, tempToken: handle, maskedEmail: login.maskedEmail }
    })
  }

  /**
   * Complete the outstanding account sign-in.
   * @param params - local challenge handle and TOTP code.
   * @returns committed sign-in status.
   */
  signIn2FA(params: { tempToken: string; totpCode: string }): Promise<WeilaiStatusResponse> {
    return this.enqueue(async () => {
      const pending = this.pending
      if (pending === undefined || pending.handle !== params.tempToken) {
        throw new WeilaiError('Start WeiLai account sign-in to get a new 2FA challenge.', 'WEILAI_2FA_REQUIRED', 400)
      }
      const login = await verifyWeilaiLogin2FA(pending.baseUrl, { tempToken: pending.token, totpCode: params.totpCode }, this.fetchFn)
      this.pending = undefined
      return this.finishLogin(pending.baseUrl, login)
    })
  }

  /**
   * Validate and persist a direct API key.
   * @param params - site URL and API key.
   * @returns committed sign-in status.
   */
  signInApiKey(params: WeilaiApiKeyLogin): Promise<WeilaiStatusResponse> {
    return this.enqueue(async () => {
      this.pending = undefined
      await this.publish({
        mode: 'api_key', baseUrl: site(params.baseUrl), apiKey: params.apiKey.trim(), previousDefault: this.defaultBeforeLogin(),
        imageApiKey: params.imageApiKey?.trim() || undefined, defaultImageModel: params.defaultImageModel?.trim() || undefined,
      })
      await this.updateDefault(true).catch(this.report)
      return this.status()
    })
  }

  /**
   * Remove local credentials, challenges and chat routes.
   * @returns signed-out status.
   */
  signOut(): Promise<WeilaiStatusResponse> {
    return this.enqueue(async () => {
      const previous = this.config?.previousDefault
      await this.store.clear()
      this.pending = undefined
      this.config = null
      this.catalog = undefined
      this.routes.replace(undefined)
      this.error = undefined
      await this.notifyRoutesChanged()
      const settings = this.ctx.get('agentDefaultModel')
      if (previous !== undefined && settings?.currentSelection().provider.startsWith(WEILAI_ROUTE_PREFIX)) {
        const { provider, model, reasoningEffort } = previous
        await settings.saveSelection({
          provider, model, ...reasoningEffort === undefined ? {} : { reasoningEffort: brandString<ReasoningEffortId>(reasoningEffort) },
        }).catch(this.report)
      }
      return this.status()
    })
  }

  /**
   * Create a key in the signed-in account.
   * @param params - new key name and optional group.
   * @returns masked key metadata.
   */
  createKey(params: WeilaiCreateKey): Promise<WeilaiApiKeyItem> {
    return this.enqueue(async () => {
      const key = await this.withAccount(account => createWeilaiApiKey(account.baseUrl, account.accessToken, params, this.fetchFn))
      const account = this.requiredAccount()
      const next = withDefaultKeys({ ...account, keys: [...account.keys.filter(existing => existing.id !== key.id), key] })
      try {
        await this.publish(next)
      } catch (error) {
        // The upstream create has committed. Keep the key and let refresh retry discovery.
        this.config = next
        await this.store.write(next).catch(this.report)
        this.report(error)
      }
      return toPublicWeilaiKey(key)
    })
  }

  /**
   * Save preferred chat and image keys and the initial image model.
   * @param params - omitted preferences stay unchanged; null resets them.
   * @returns status with the new selections and chat catalog.
   */
  selectKeys(params: WeilaiKeyPreferences): Promise<WeilaiStatusResponse> {
    return this.enqueue(async () => {
      const config = this.config
      const defaultImageModel = params.defaultImageModel === undefined
        ? config?.defaultImageModel : params.defaultImageModel?.trim() || undefined
      if (config !== null && params.chatKeyId === undefined && params.imageKeyId === undefined) {
        const next = { ...config, defaultImageModel }
        await this.store.write(next)
        this.config = next
        return this.status()
      }
      const account = this.requiredAccount()
      const keys = getUsableWeilaiKeys(account.keys)
      if (params.chatKeyId != null && !keys.some(key => key.id === params.chatKeyId
        && !isWeilaiImageOnlyGroup(key.groupName ?? key.group?.name ?? key.name))) {
        throw new WeilaiError('Select a usable chat key.', 'WEILAI_INVALID_KEY', 400)
      }
      if (params.imageKeyId != null && !keys.some(key => key.id === params.imageKeyId)) {
        throw new WeilaiError('Select a usable image key.', 'WEILAI_INVALID_KEY', 400)
      }
      const next = withDefaultKeys({
        ...account,
        defaultImageModel,
        defaultChatKeyId: params.chatKeyId === undefined ? account.defaultChatKeyId : params.chatKeyId ?? undefined,
        defaultImageKeyId: params.imageKeyId === undefined ? account.defaultImageKeyId : params.imageKeyId ?? undefined,
      })
      await this.publish(next)
      await this.updateDefault(false).catch(this.report)
      return this.status()
    })
  }

  /**
   * Refresh account and model data while retaining the last committed catalog on failure.
   * @returns updated status.
   */
  refresh(): Promise<WeilaiStatusResponse> {
    return this.enqueue(async () => {
      try {
        await this.refreshCurrent()
      } catch (error) {
        this.report(error)
        throw error
      }
      return this.status()
    })
  }

  /**
   * Wait for outstanding auth mutations after cancellation and release all chat routes.
   * @returns when auth operations and registrations have settled.
   */
  async dispose(): Promise<void> {
    await this.queue
    this.routes.dispose()
    this.pending = undefined
    this.config = null
    this.catalog = undefined
  }
}
