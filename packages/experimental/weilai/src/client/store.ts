/** Reactive WeiLai state owned by one Client plugin instance. */
import { useSyncExternalStore } from 'react'
import { WEILAI_DEFAULT_IMAGE_MODELS } from '../types.ts'
import type {
  WeilaiApiKeyItem, WeilaiCollabConfig, WeilaiCollabStateResponse, WeilaiCreateKey, WeilaiImageBatchResult,
  WeilaiImageEditRequest, WeilaiImageGenerationRequest, WeilaiImageGenerationResult, WeilaiImageHistoryEntry,
  WeilaiKeyGroup, WeilaiKeyPreferences, WeilaiPublicSettings, WeilaiRegisterAccountRequest,
  WeilaiRemotePublicState, WeilaiRemoteUpdateRequest, WeilaiSendVerifyCodeRequest, WeilaiSendVerifyCodeResult,
  WeilaiStatusResponse,
} from '../types.ts'
import { WeilaiClientError, type WeilaiClientApi } from './api.ts'
import type { WeilaiLocaleKey } from './locales.ts'

type Operation =
  | 'status' | 'settings' | 'login' | 'verifyCode' | 'keys' | 'account' | 'models' | 'image' | 'history' | 'collab' | 'remote'

/** Immutable snapshot read by the browser's subscribed surfaces. */
export interface WeilaiClientState {
  status: WeilaiStatusResponse | undefined
  publicSettings: WeilaiPublicSettings | undefined
  collab: WeilaiCollabStateResponse | undefined
  remote: WeilaiRemotePublicState | undefined
  keys: readonly WeilaiApiKeyItem[]
  groups: readonly WeilaiKeyGroup[]
  imageModels: readonly string[]
  gallery: readonly WeilaiImageGenerationResult[]
  history: readonly WeilaiImageHistoryEntry[]
  loginOpen: boolean
  collabOpen: boolean
  loading: Partial<Record<Operation, boolean>>
  error: Partial<Record<Operation, WeilaiLocaleKey | undefined>>
}

function errorKey(error: unknown, fallback: WeilaiLocaleKey): WeilaiLocaleKey {
  if (!(error instanceof WeilaiClientError)) return fallback
  switch (error.code) {
    case 'WEILAI_INVALID_URL': return 'invalidUrl'
    case 'WEILAI_INVALID_KEY': return 'invalidKey'
    case 'WEILAI_IMAGE_KEY_REQUIRED':
    case 'WEILAI_ACCOUNT_REQUIRED': return 'signInRequired'
    case 'WEILAI_VERIFY_CODE_FAILED': return 'verifyCodeFailed'
    case 'WEILAI_REGISTER_FAILED': return 'registerFailed'
    case 'WEILAI_UNAUTHORIZED':
    case 'WEILAI_FORBIDDEN': return 'ownerRequired'
    case 'WEILAI_HTTP': return error.status === 401 || error.status === 403 ? 'ownerRequired' : fallback
    default: return fallback
  }
}

/** Coordinate request status and keep credentials out of Client state. */
export class WeilaiClientStore {
  private snapshot: WeilaiClientState = {
    status: undefined, publicSettings: undefined, collab: undefined, remote: undefined, keys: [], groups: [],
    imageModels: WEILAI_DEFAULT_IMAGE_MODELS, gallery: [], history: [],
    loginOpen: false, collabOpen: false, loading: {}, error: {},
  }
  private readonly listeners = new Set<() => void>()
  private revision = 0

  constructor(readonly api: WeilaiClientApi, private readonly signal: AbortSignal) {}

  /** @returns Current state; identity changes only on publication. */
  getSnapshot = () => this.snapshot

  /** @param listener - state change callback. @returns unsubscribe function. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private patch(value: Partial<WeilaiClientState>): void {
    if (this.signal.aborted) return
    this.snapshot = { ...this.snapshot, ...value }
    for (const listener of this.listeners) listener()
  }

  private async run<T>(operation: Operation, fallback: WeilaiLocaleKey, action: () => Promise<T>): Promise<T | undefined> {
    if (this.signal.aborted || this.snapshot.loading[operation]) return
    this.patch({ loading: { ...this.snapshot.loading, [operation]: true }, error: { ...this.snapshot.error, [operation]: undefined } })
    try {
      const result = await action()
      this.signal.throwIfAborted()
      return result
    } catch (error) {
      this.patch({ error: { ...this.snapshot.error, [operation]: errorKey(error, fallback) } })
    } finally {
      this.patch({ loading: { ...this.snapshot.loading, [operation]: false } })
    }
  }

  private publishStatus(status: WeilaiStatusResponse): void {
    const previous = this.snapshot.status?.config
    const config = status.config
    const changed = previous?.mode !== config?.mode || previous?.baseUrl !== config?.baseUrl
      || (previous?.mode === 'account' && config?.mode === 'account' && previous.user.id !== config.user.id)
    this.patch({
      status, keys: config?.mode === 'account' ? config.keys : [],
      ...changed && { groups: [], imageModels: WEILAI_DEFAULT_IMAGE_MODELS },
      ...config !== null && { loginOpen: false },
    })
  }

  /** @param upstream - when true, reload model and balance data before publishing status. */
  async refreshStatus(upstream = false): Promise<void> {
    const revision = this.revision
    if (upstream) {
      const status = await this.changeAccount(() => this.api.refresh())
      if (status !== undefined) {
        const tasks: Promise<unknown>[] = [this.loadKeys(), this.loadImageModels()]
        if (this.snapshot.collab !== undefined || this.snapshot.collabOpen) tasks.push(this.loadCollab())
        await Promise.all(tasks)
      }
      return
    }
    await this.run('status', 'requestFailed', async () => {
      const status = await this.api.status()
      if (revision === this.revision) this.publishStatus(status)
    })
  }

  /** @param baseUrl - optional override endpoint to inspect registration flags and menus. */
  async loadPublicSettings(baseUrl?: string): Promise<void> {
    await this.run('settings', 'requestFailed', async () => {
      this.patch({ publicSettings: await this.api.publicSettings(baseUrl) })
    })
  }

  private async signIn<T extends WeilaiStatusResponse | { requires2FA: true }>(
    execute: () => Promise<T>, fallback: WeilaiLocaleKey,
  ): Promise<T | undefined> {
    return this.run('login', fallback, async () => {
      const result = await execute()
      if (!('requires2FA' in result)) {
        this.revision++
        this.publishStatus(result)
        if (this.snapshot.collab !== undefined || this.snapshot.collabOpen) void this.loadCollab()
      }
      return result
    })
  }

  /** @param params - account credentials. @returns status or the pending TOTP challenge. */
  loginAccount(params: Parameters<WeilaiClientApi['loginAccount']>[0]) {
    return this.signIn(() => this.api.loginAccount(params), 'signInFailed')
  }

  /** @param params - challenge handle and six-digit code. @returns committed status on success. */
  verify2FA(params: Parameters<WeilaiClientApi['verify2FA']>[0]) {
    return this.signIn(() => this.api.verify2FA(params), 'codeFailed')
  }

  /** @param params - site and email for verification code delivery. @returns delivery confirmation. */
  sendVerifyCode(params: WeilaiSendVerifyCodeRequest): Promise<WeilaiSendVerifyCodeResult | undefined> {
    return this.run('verifyCode', 'verifyCodeFailed', () => this.api.sendVerifyCode(params))
  }

  /** @param params - new account registration details. @returns committed status on success. */
  registerAccount(params: WeilaiRegisterAccountRequest) {
    return this.signIn(() => this.api.registerAccount(params), 'registerFailed')
  }

  /** @param params - direct gateway keys and preferences. @returns committed status on success. */
  loginApiKey(params: Parameters<WeilaiClientApi['loginApiKey']>[0]) {
    return this.signIn(() => this.api.loginApiKey(params), 'signInFailed')
  }

  private changeAccount(execute: () => Promise<WeilaiStatusResponse>) {
    return this.run('account', 'requestFailed', async () => {
      const status = await execute()
      this.revision++
      this.publishStatus(status)
      return status
    })
  }

  /** Clear the Host's sign-in and reset account data on success. */
  async logout(): Promise<void> {
    const status = await this.changeAccount(() => this.api.logout())
    if (status !== undefined && (this.snapshot.collab !== undefined || this.snapshot.collabOpen)) void this.loadCollab()
  }

  /** Load saved multi-model collaboration config and active routes. */
  async loadCollab(): Promise<WeilaiCollabStateResponse | undefined> {
    return this.run('collab', 'collabFailed', async () => {
      const collab = await this.api.collab()
      this.patch({ collab })
      return collab
    })
  }

  /** @param config - updated collaboration preferences. @returns persisted state on success. */
  async saveCollab(config: WeilaiCollabConfig): Promise<WeilaiCollabStateResponse | undefined> {
    return this.run('collab', 'collabFailed', async () => {
      const collab = await this.api.saveCollab(config)
      this.patch({ collab })
      return collab
    })
  }

  /** Automatically assign best-fit WeiLai group models to specialist roles. */
  async autoAssignCollab(): Promise<WeilaiCollabStateResponse | undefined> {
    return this.run('collab', 'collabFailed', async () => {
      const collab = await this.api.autoAssignCollab()
      this.patch({ collab })
      return collab
    })
  }

  /** Load desktop remote access status and QR pairing metadata. */
  async loadRemote(): Promise<WeilaiRemotePublicState | undefined> {
    return this.run('remote', 'remoteFailed', async () => {
      const remote = await this.api.remote()
      this.patch({ remote })
      return remote
    })
  }

  /** @param patch - updated remote access settings. @returns refreshed remote state. */
  async updateRemote(patch: WeilaiRemoteUpdateRequest): Promise<WeilaiRemotePublicState | undefined> {
    return this.run('remote', 'remoteFailed', async () => {
      const remote = await this.api.updateRemote(patch)
      this.patch({ remote })
      return remote
    })
  }

  /** Rotate pairing code for future QR scans. */
  async rotateRemoteCode(): Promise<WeilaiRemotePublicState | undefined> {
    return this.run('remote', 'remoteFailed', async () => {
      const remote = await this.api.rotateRemoteCode()
      this.patch({ remote })
      return remote
    })
  }

  /** @param mobileId - paired mobile id to revoke immediately. */
  async revokeRemoteDevice(mobileId: string): Promise<WeilaiRemotePublicState | undefined> {
    return this.run('remote', 'remoteFailed', async () => {
      const remote = await this.api.revokeRemoteDevice(mobileId)
      this.patch({ remote })
      return remote
    })
  }

  /** Load masked key metadata and the group directory for the current account. */
  async loadKeys(): Promise<void> {
    if (this.snapshot.status?.config?.mode !== 'account') return
    const revision = this.revision
    await this.run('keys', 'requestFailed', async () => {
      const directory = await this.api.keys()
      if (revision === this.revision) this.patch(directory)
    })
  }

  /** @param params - key name and optional group. @returns the masked created key on success. */
  async createKey(params: WeilaiCreateKey): Promise<WeilaiApiKeyItem | undefined> {
    const created = await this.run('account', 'requestFailed', async () => {
      const { key } = await this.api.createKey(params)
      this.revision++
      this.patch({ keys: [...this.snapshot.keys.filter(existing => existing.id !== key.id), key] })
      const status = await this.api.status().catch(() => undefined)
      if (status !== undefined) this.publishStatus(status)
      return key
    })
    if (created !== undefined) void this.loadKeys()
    return created
  }

  /** @param params - key and model preferences. @returns committed status on success. */
  async selectKeys(params: WeilaiKeyPreferences) {
    const status = await this.changeAccount(() => this.api.selectKeys(params))
    if (status !== undefined && params.imageKeyId !== undefined) void this.loadImageModels()
    return status
  }

  /** Load gateway image models for the active sign-in. */
  async loadImageModels(): Promise<void> {
    const revision = this.revision
    await this.run('models', 'requestFailed', async () => {
      const { models } = await this.api.imageModels()
      if (revision === this.revision) this.patch({ imageModels: models.length > 0 ? models : WEILAI_DEFAULT_IMAGE_MODELS })
    })
  }

  /** Load persisted image creation history from the Host. */
  async loadImageHistory(): Promise<void> {
    await this.run('history', 'requestFailed', async () => {
      const { items } = await this.api.imageHistory()
      this.patch({ history: items })
    })
  }

  /** @param filename - saved PNG filename to remove from history. */
  async deleteImageHistory(filename: string): Promise<void> {
    await this.run('history', 'requestFailed', async () => {
      const { deleted } = await this.api.deleteImageHistory(filename)
      if (deleted) {
        this.patch({
          history: this.snapshot.history.filter(item => item.filename !== filename),
          gallery: this.snapshot.gallery.filter(item => item.filename !== filename),
        })
      }
    })
  }

  private async runImage(
    mode: 'generate' | 'edit',
    meta: { model: string; prompt: string; size?: string | undefined; aspectRatio?: string | undefined; quality?: string | undefined },
    execute: () => Promise<WeilaiImageBatchResult>,
  ): Promise<WeilaiImageBatchResult | undefined> {
    const result = await this.run('image', 'imageFailed', execute)
    if (result !== undefined) {
      const createdAt = Date.now()
      const newHistory: WeilaiImageHistoryEntry[] = result.items.map(item => ({
        ...item,
        id: item.filename,
        mode,
        model: meta.model,
        prompt: meta.prompt,
        size: meta.size,
        aspectRatio: meta.aspectRatio,
        quality: meta.quality,
        createdAt,
      }))
      const existingNames = new Set(result.items.map(item => item.filename))
      this.patch({
        gallery: [...result.items, ...this.snapshot.gallery.filter(item => !existingNames.has(item.filename))],
        history: [...newHistory, ...this.snapshot.history.filter(item => !existingNames.has(item.filename))].slice(0, 100),
      })
    }
    return result
  }

  /** @param params - generation request. @returns saved image batch on success. */
  generateImage(params: WeilaiImageGenerationRequest) {
    return this.runImage('generate', params, () => this.api.generateImage(params))
  }

  /** @param params - edit request with source image. @returns saved image batch on success. */
  editImage(params: WeilaiImageEditRequest) {
    return this.runImage('edit', params, () => this.api.editImage(params))
  }

  /** Open the global sign-in modal. */
  openLogin = (): void => {
    this.patch({ loginOpen: true, error: { ...this.snapshot.error, login: undefined, verifyCode: undefined } })
    if (this.snapshot.publicSettings === undefined) void this.loadPublicSettings()
  }

  /** Dismiss the global sign-in modal. */
  closeLogin = (): void => { this.patch({ loginOpen: false }) }

  /** Open the multi-model collaboration workbench modal. */
  openCollab = (): void => {
    this.patch({ collabOpen: true, error: { ...this.snapshot.error, collab: undefined } })
    void this.loadCollab()
  }

  /** Dismiss the multi-model collaboration workbench modal. */
  closeCollab = (): void => { this.patch({ collabOpen: false }) }

  /** Clear sign-in errors when switching auth modes. */
  clearLoginError = (): void => { this.patch({ error: { ...this.snapshot.error, login: undefined, verifyCode: undefined } }) }
}

/**
 * Subscribe a React component to the shared WeiLai client store.
 * @param store - store instance provided by the client plugin.
 * @returns the latest immutable WeiLai client snapshot.
 */
export function useWeilai(store: WeilaiClientStore): WeilaiClientState {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
