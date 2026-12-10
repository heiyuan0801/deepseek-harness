/** Same-origin WeiLai Host API transport and response decoding. */
import { brandNumber } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'
import { WEILAI_API_PREFIX } from '../types.ts'
import type {
  WeilaiApiKeyLogin, WeilaiCollabConfig, WeilaiCreateKey, WeilaiGroupId, WeilaiImageEditRequest, WeilaiImageGenerationRequest,
  WeilaiKeyId, WeilaiKeyPreferences, WeilaiRegisterAccountRequest, WeilaiRemoteUpdateRequest, WeilaiSendVerifyCodeRequest,
  WeilaiUserId,
} from '../types.ts'

const id = z.number().int().positive()
const keyId = id.transform(brandNumber<WeilaiKeyId>)
const groupId = id.transform(brandNumber<WeilaiGroupId>)
const string = z.string()
const text = string.optional()
const group = z.object({ id: groupId, name: string, platform: string })
const key = z.object({
  id: keyId, name: string, maskedKey: string, status: string, groupId: groupId.optional(),
  groupName: text, platform: text, group: group.optional(), expiresAt: text,
  quota: z.number().optional(), quotaUsed: z.number().optional(),
})
const publicConfig = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('api_key'), baseUrl: string, maskedApiKey: string, maskedImageApiKey: text, defaultImageModel: text }),
  z.object({
    mode: z.literal('account'), baseUrl: string, defaultImageModel: text,
    user: z.object({
      id: id.transform(brandNumber<WeilaiUserId>), email: string, username: text, balance: z.number().optional(), role: text,
    }),
    keys: z.array(key), defaultChatKeyId: keyId.optional(), defaultImageKeyId: keyId.optional(),
  }),
])
const groupSummary = z.object({ provider: string, displayName: string, keyId: keyId.optional(), models: z.array(string) })
const status = z.object({
  config: publicConfig.nullable(), restoring: z.literal(true).optional(),
  groups: z.array(groupSummary),
  defaultSelection: z.object({ provider: string, model: string }).optional(),
  error: z.object({ code: string, message: string }).optional(),
})
const collabRole = z.object({
  id: string, name: string, description: string, enabled: z.boolean(),
  provider: text, model: text, reasoningEffort: text,
})
const collabState = z.object({
  config: z.object({ enabled: z.boolean(), autoTeamMode: z.boolean(), roles: z.array(collabRole) }),
  availableRoutes: z.array(groupSummary),
})
const remotePairedDevice = z.object({
  id: string, name: string, via: z.enum(['lan', 'relay']), createdAt: string, lastSeenAt: string,
})
const remoteState = z.object({
  enabled: z.boolean(),
  deviceId: string,
  deviceName: string,
  pairingCode: string,
  lanEnabled: z.boolean(),
  lanPort: z.number(),
  lanActivePort: z.number().optional(),
  lanUrls: z.array(string),
  lanError: text,
  relayEnabled: z.boolean(),
  relayUrl: string,
  hasRelaySecret: z.boolean(),
  relayStatus: z.enum(['disabled', 'unconfigured', 'connecting', 'connected', 'error']),
  relayError: text,
  pairedDevices: z.array(remotePairedDevice),
  pairingPayload: z.object({
    v: z.literal(1),
    deviceId: string,
    deviceName: string,
    code: string,
    relayUrl: text,
    lanUrls: z.array(string),
  }),
  directPairUrl: text,
})
const signIn = z.union([status, z.object({ requires2FA: z.literal(true), tempToken: string, maskedEmail: text })])
const settings = z.object({
  siteName: string, siteSubtitle: text, version: text, apiBaseUrl: text, totpEnabled: z.boolean(),
  registrationEnabled: z.boolean().default(true),
  emailVerifyEnabled: z.boolean().default(false),
  promoCodeEnabled: z.boolean().default(false),
  invitationCodeEnabled: z.boolean().default(false),
  contactInfo: text,
  customEndpoints: z.array(z.record(string, z.unknown())), customMenuItems: z.array(z.record(string, z.unknown())),
})
const verifyCodeResult = z.object({ message: string, countdown: z.number().int().nonnegative() })
const pngName = string.regex(/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\.png$/)
const imageItem = z.object({
  filename: pngName, filePath: string, revisedPrompt: text, previewUrl: string,
}).refine(value => value.previewUrl === `${WEILAI_API_PREFIX}/images/${value.filename}`)
const imageBatch = z.object({
  filename: pngName, filePath: string, revisedPrompt: text, previewUrl: string,
  items: z.array(imageItem).min(1).optional(),
}).refine(value => value.previewUrl === `${WEILAI_API_PREFIX}/images/${value.filename}`).transform(value => ({
  ...value,
  items: value.items ?? [{
    filename: value.filename, filePath: value.filePath, previewUrl: value.previewUrl, revisedPrompt: value.revisedPrompt,
  }],
}))
const historyEntry = z.object({
  id: string, mode: z.enum(['generate', 'edit']), model: string, prompt: string,
  size: text, aspectRatio: text, quality: text, createdAt: z.number(),
  filename: pngName, filePath: string, revisedPrompt: text, previewUrl: string,
}).refine(value => value.previewUrl === `${WEILAI_API_PREFIX}/images/${value.filename}`)
const failure = z.object({ code: string, message: text })

/** A Host HTTP or response-decoding failure, carrying the error code and optional safe message. */
export class WeilaiClientError extends Error {
  constructor(readonly code: string, readonly status: number, readonly detail?: string) { super(detail || code) }
}

/** Controller for requests to the same-origin Host. */
export type WeilaiClientApi = ReturnType<typeof createWeilaiClientApi>

/**
 * Create an API client using the authenticated browser cookie, as the Host UI does.
 * @param base - current document URL used to resolve the Host origin.
 * @param fetchFn - browser Fetch implementation.
 * @param signal - Client plugin lifetime signal.
 * @returns typed WeiLai operations.
 */
export function createWeilaiClientApi(base: string, fetchFn: typeof fetch, signal: AbortSignal) {
  const origin = new URL(base).origin
  async function request<T>(path: string, schema: z.ZodType<T>, method = 'GET', data?: object): Promise<T> {
    const response = await fetchFn(new URL(`${WEILAI_API_PREFIX}${path}`, origin), {
      credentials: 'same-origin', method, signal, redirect: 'error',
      ...data === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) },
    })
    const payload: unknown = await response.json().catch(() => undefined)
    if (!response.ok) {
      const parsed = failure.safeParse(payload).data
      throw new WeilaiClientError(parsed?.code ?? 'WEILAI_HTTP', response.status, parsed?.message)
    }
    const decoded = schema.safeParse(payload)
    if (!decoded.success) throw new WeilaiClientError('WEILAI_RESPONSE', response.status)
    return decoded.data
  }
  return {
    status: () => request('/status', status),
    publicSettings: (baseUrl?: string) => request(
      baseUrl ? `/public-settings?baseUrl=${encodeURIComponent(baseUrl)}` : '/public-settings',
      settings,
    ),
    loginAccount: (params: { baseUrl: string; email: string; password: string }) => request('/login/account', signIn, 'POST', params),
    verify2FA: (params: { tempToken: string; totpCode: string }) => request('/login/2fa', status, 'POST', params),
    sendVerifyCode: (params: WeilaiSendVerifyCodeRequest) => request('/register/send-code', verifyCodeResult, 'POST', params),
    registerAccount: (params: WeilaiRegisterAccountRequest) => request('/register', status, 'POST', params),
    loginApiKey: (params: WeilaiApiKeyLogin) => request('/login/apikey', status, 'POST', params),
    logout: () => request('/logout', status, 'POST'),
    refresh: () => request('/refresh', status, 'POST'),
    collab: () => request('/collab', collabState),
    saveCollab: (params: WeilaiCollabConfig) => request('/collab', collabState, 'POST', params),
    autoAssignCollab: () => request('/collab/auto-assign', collabState, 'POST'),
    remote: () => request('/remote', remoteState),
    updateRemote: (params: WeilaiRemoteUpdateRequest) => request('/remote', remoteState, 'POST', params),
    rotateRemoteCode: () => request('/remote/rotate-code', remoteState, 'POST'),
    revokeRemoteDevice: (mobileId: string) => request(`/remote/devices/${encodeURIComponent(mobileId)}`, remoteState, 'DELETE'),
    keys: () => request('/keys', z.object({ keys: z.array(key), groups: z.array(group) })),
    createKey: (params: WeilaiCreateKey) => request('/keys', z.object({ key }), 'POST', params),
    selectKeys: (params: WeilaiKeyPreferences) => request('/keys/select', status, 'POST', params),
    imageModels: () => request('/image/models', z.object({ models: z.array(string) })),
    generateImage: (params: WeilaiImageGenerationRequest) => request('/image/generate', imageBatch, 'POST', params),
    editImage: (params: WeilaiImageEditRequest) => request('/image/edit', imageBatch, 'POST', params),
    imageHistory: () => request('/image/history', z.object({ items: z.array(historyEntry) })),
    deleteImageHistory: (filename: string) => request(`/image/history/${encodeURIComponent(filename)}`, z.object({ deleted: z.boolean() }), 'DELETE'),
    readImage: async (previewUrl: string) => {
      const url = new URL(previewUrl, origin)
      if (url.origin !== origin || !url.pathname.startsWith(`${WEILAI_API_PREFIX}/images/`)) throw new WeilaiClientError('WEILAI_RESPONSE', 0)
      const response = await fetchFn(url, { credentials: 'same-origin', signal, redirect: 'error' })
      if (!response.ok) throw new WeilaiClientError('WEILAI_IMAGE_READ', response.status)
      return response.blob()
    },
  }
}
