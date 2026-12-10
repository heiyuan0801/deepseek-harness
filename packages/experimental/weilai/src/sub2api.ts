/** Translate Sub2API HTTP responses into WeiLai host data. */
import { brandNumber } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'
import { WeilaiError } from './errors.ts'
import { isWeilaiImageOnlyGroup, normalizeWeilaiBaseUrl, WEILAI_SITE_NAME } from './types.ts'
import type {
  WeilaiGroupId, WeilaiKeyId, WeilaiModel, WeilaiModelPlazaGroup, WeilaiPublicSettings, WeilaiRegisterAccountRequest,
  WeilaiSecretKey, WeilaiSendVerifyCodeResult, WeilaiUserAccount, WeilaiUserId,
} from './types.ts'

const metadataResponseLimit = 8 * 1024 * 1024
const id = z.number().int().positive()
const text = z.string().min(1)
const group = z.object({ id, name: text, platform: text })
const user = z.object({
  id, email: text, username: z.string().optional(), balance: z.number().optional(), role: z.string().optional(),
})
const key = z.object({
  id, name: text, key: z.string(), status: text, group_id: id.nullish(), group: group.nullish(),
  group_name: text.nullish(), platform: text.nullish(), expires_at: z.string().nullish(),
  quota: z.number().nullish(), quota_used: z.number().nullish(),
})
const contextSize = z.number().positive().optional().catch(undefined)
const model = z.object({
  id: text.optional(), name: text.optional(), platform: text.nullish(),
  context_window: contextSize, context_length: contextSize,
})
  .refine(value => value.id !== undefined || value.name !== undefined, 'A model must have an id or name')
const plazaGroup = group.extend({
  description: z.string().nullish(), models: z.array(model).nullish(),
})
const tokens = z.object({ access_token: text, refresh_token: text.nullish() })
const login = tokens.extend({ user })
const challenge = z.object({ requires_2fa: z.literal(true), temp_token: text, user_email_masked: z.string().optional() })
const verification = z.object({ message: text, countdown: z.number().int().nonnegative().default(60) })
const rejection = z.object({ code: z.number().optional(), message: z.unknown() })
const ownerMessage = z.string().trim().min(1).max(300).refine(message => !/[<>\p{C}]/u.test(message))
const settings = z.object({
  site_name: z.string().nullish(), site_subtitle: z.string().nullish(), version: z.string().nullish(),
  api_base_url: z.string().nullish(), totp_enabled: z.boolean().nullish(), contact_info: z.string().nullish(),
  registration_enabled: z.boolean().nullish(), email_verify_enabled: z.boolean().nullish(),
  promo_code_enabled: z.boolean().nullish(), invitation_code_enabled: z.boolean().nullish(),
  custom_endpoints: z.array(z.record(z.string(), z.unknown())).nullish(),
  custom_menu_items: z.array(z.record(z.string(), z.unknown())).nullish(),
})

/** New or rotated account credentials. */
export interface WeilaiJwt {
  accessToken: string
  refreshToken?: string | undefined
}

/** Account credentials and profile after sign-in, registration, or TOTP verification. */
export interface WeilaiAccountLoginSuccess extends WeilaiJwt {
  requires2FA: false
  user: WeilaiUserAccount
}

/** A sign-in may require an additional TOTP challenge. */
export type WeilaiAccountLogin = WeilaiAccountLoginSuccess | { requires2FA: true; tempToken: string; maskedEmail?: string | undefined }

function endpoint(baseUrl: string, pathname: string): string {
  try {
    return normalizeWeilaiBaseUrl(baseUrl) + pathname
  } catch (cause) {
    throw new WeilaiError('Enter a valid WeiLai site URL.', 'WEILAI_INVALID_URL', 400, { cause })
  }
}

/**
 * Read the complete response within a byte limit, cancelling an oversized stream.
 * @param response - successful upstream response.
 * @param limit - maximum bytes accepted from the body.
 * @returns the downloaded bytes.
 */
export async function readWeilaiResponseBytes(response: Response, limit: number): Promise<Buffer> {
  const reader = response.body?.getReader()
  if (reader === undefined) return Buffer.alloc(0)
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return Buffer.concat(chunks, size)
      size += chunk.value.byteLength
      if (size > limit) {
        await reader.cancel()
        throw new WeilaiError('The WeiLai response exceeds the byte limit.', 'WEILAI_UPSTREAM_TOO_LARGE', 502)
      }
      chunks.push(chunk.value)
    }
  } catch (cause) {
    if (cause instanceof WeilaiError || (cause instanceof Error && cause.name === 'AbortError')) throw cause
    throw new WeilaiError('Could not read the complete WeiLai response.', 'WEILAI_UPSTREAM_DATA', 502, { cause })
  } finally {
    reader.releaseLock()
  }
}

/**
 * Make a JSON API request without forwarding credentials through a redirect.
 * @param fetchFn - Fetch implementation for this operation.
 * @param url - absolute upstream URL.
 * @param init - request options.
 * @param limit - maximum response bytes; the default is for account and model metadata.
 * @returns decoded JSON; upstream error bodies are excluded from diagnostics.
 */
export async function requestWeilaiJson(
  fetchFn: typeof fetch, url: string, init?: RequestInit, limit = metadataResponseLimit,
): Promise<unknown> {
  const response = await requestWeilaiResponse(fetchFn, url, init)
  if (!response.ok) {
    await response.body?.cancel()
    throw new WeilaiError(`WeiLai API returned HTTP ${response.status}.`, 'WEILAI_UPSTREAM', upstreamStatus(response.status))
  }
  return readWeilaiJson(response, limit)
}

function upstreamStatus(status: number): number {
  return [400, 401, 403, 404, 409, 422, 429].includes(status) ? status : 502
}

async function requestWeilaiResponse(fetchFn: typeof fetch, url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetchFn(url, { ...init, redirect: 'error' })
  } catch (cause) {
    init?.signal?.throwIfAborted()
    if (cause instanceof Error && cause.name === 'AbortError') throw cause
    throw new WeilaiError('Could not reach the WeiLai API. Check the site URL and connection.', 'WEILAI_NETWORK', 502, { cause })
  }
}

async function readWeilaiJson(response: Response, limit: number): Promise<unknown> {
  const bytes = await readWeilaiResponseBytes(response, limit)
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'))
    return value
  } catch (cause) {
    throw new WeilaiError('WeiLai returned invalid JSON.', 'WEILAI_UPSTREAM_DATA', 502, { cause })
  }
}

function unwrap(data: unknown): unknown {
  if (typeof data !== 'object' || data === null) return data
  if ('code' in data && typeof data.code === 'number' && data.code !== 0) {
    throw new WeilaiError('The WeiLai API rejected the request.', 'WEILAI_UPSTREAM', 502)
  }
  return 'data' in data ? data.data : data
}

function parse<T>(schema: z.ZodType<T>, value: unknown, resource: string): T {
  const decoded = schema.safeParse(value)
  if (decoded.success) return decoded.data
  throw new WeilaiError(`WeiLai returned invalid ${resource} data.`, 'WEILAI_UPSTREAM_DATA', 502)
}

function auth(credential?: string): Record<string, string> {
  return credential === undefined ? {} : { authorization: `Bearer ${credential}` }
}

async function sub2api(
  baseUrl: string, route: string, fetchFn: typeof fetch, credential?: string, body?: object,
): Promise<unknown> {
  const headers = auth(credential)
  if (body === undefined) return unwrap(await requestWeilaiJson(fetchFn, endpoint(baseUrl, route), { headers }))
  headers['content-type'] = 'application/json'
  return unwrap(await requestWeilaiJson(fetchFn, endpoint(baseUrl, route), {
    method: 'POST', headers, body: JSON.stringify(body),
  }))
}

async function registrationRequest<T>(
  url: string, params: object, fetchFn: typeof fetch, schema: z.ZodType<T>,
  failure: { code: 'WEILAI_VERIFY_CODE_FAILED' | 'WEILAI_REGISTER_FAILED'; message: string; secrets?: readonly (string | undefined)[] },
): Promise<T> {
  let status = 502
  try {
    const response = await requestWeilaiResponse(fetchFn, url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params),
    })
    status = upstreamStatus(response.status)
    const value = await readWeilaiJson(response, metadataResponseLimit)
    const envelope = rejection.safeParse(value)
    const code = envelope.data?.code ?? 0
    if (!response.ok || code !== 0) {
      const message = ownerMessage.safeParse(envelope.data?.message)
      const displayable = response.status < 500 && message.success
        && !failure.secrets?.some(secret => secret && message.data.includes(secret))
      throw new WeilaiError(displayable ? message.data : failure.message, failure.code, status)
    }
    return parse(schema, unwrap(value), 'registration')
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'AbortError') throw cause
    if (cause instanceof WeilaiError && cause.code === failure.code) throw cause
    throw new WeilaiError(failure.message, failure.code, status, { cause })
  }
}

function account(raw: z.infer<typeof user>): WeilaiUserAccount {
  return { ...raw, id: brandNumber<WeilaiUserId>(raw.id) }
}

function jwt(raw: z.infer<typeof tokens>): WeilaiJwt {
  return { accessToken: raw.access_token, refreshToken: raw.refresh_token ?? undefined }
}

function signedInAccount(raw: z.infer<typeof login>): WeilaiAccountLoginSuccess {
  return { requires2FA: false, ...jwt(raw), user: account(raw.user) }
}

function keyItem(raw: z.infer<typeof key>): WeilaiSecretKey {
  return {
    id: brandNumber<WeilaiKeyId>(raw.id), name: raw.name, key: raw.key, status: raw.status,
    groupId: raw.group_id != null ? brandNumber<WeilaiGroupId>(raw.group_id) : undefined,
    groupName: raw.group?.name ?? raw.group_name ?? undefined, platform: raw.group?.platform ?? raw.platform ?? undefined,
    group: raw.group ? { ...raw.group, id: brandNumber<WeilaiGroupId>(raw.group.id) } : undefined,
    expiresAt: raw.expires_at ?? undefined, quota: raw.quota ?? undefined, quotaUsed: raw.quota_used ?? undefined,
  }
}

function modelItem(raw: z.infer<typeof model>): WeilaiModel {
  return {
    id: raw.id ?? raw.name ?? '', name: raw.id === undefined ? undefined : raw.name, platform: raw.platform ?? undefined,
    contextWindow: raw.context_window ?? raw.context_length,
  }
}

/**
 * Read the public site identity, authentication flags, and navigation settings.
 * @param baseUrl - Sub2API installation.
 * @param fetchFn - Fetch implementation.
 * @returns site settings.
 */
export async function fetchWeilaiPublicSettings(baseUrl: string, fetchFn: typeof fetch = fetch): Promise<WeilaiPublicSettings> {
  const raw = parse(settings, await sub2api(baseUrl, '/api/v1/settings/public', fetchFn), 'public settings')
  return {
    siteName: raw.site_name || WEILAI_SITE_NAME, siteSubtitle: raw.site_subtitle ?? undefined,
    version: raw.version ?? undefined, apiBaseUrl: raw.api_base_url ?? undefined, totpEnabled: raw.totp_enabled ?? false,
    registrationEnabled: raw.registration_enabled ?? true, emailVerifyEnabled: raw.email_verify_enabled ?? false,
    promoCodeEnabled: raw.promo_code_enabled ?? false, invitationCodeEnabled: raw.invitation_code_enabled ?? false,
    contactInfo: raw.contact_info ?? undefined, customEndpoints: raw.custom_endpoints ?? [], customMenuItems: raw.custom_menu_items ?? [],
  }
}

/**
 * Send an email verification code for a new account.
 * @param baseUrl - Sub2API installation.
 * @param email - registration email address.
 * @param fetchFn - Fetch implementation.
 * @returns delivery message and resend delay in seconds.
 * @throws WeilaiError when the upstream request or response fails.
 */
export async function sendWeilaiVerifyCode(baseUrl: string, email: string, fetchFn: typeof fetch): Promise<WeilaiSendVerifyCodeResult> {
  return registrationRequest(endpoint(baseUrl, '/api/v1/auth/send-verify-code'), { email }, fetchFn, verification, {
    code: 'WEILAI_VERIFY_CODE_FAILED', message: 'Could not send the WeiLai verification code. Try again.',
  })
}

/**
 * Create a Sub2API account and read its issued credentials.
 * @param baseUrl - Sub2API installation.
 * @param params - account credentials and any required verification, promo, or invitation codes.
 * @param fetchFn - Fetch implementation.
 * @returns credentials and account profile.
 * @throws WeilaiError when the upstream request or response fails.
 */
export async function registerWeilaiAccount(
  baseUrl: string, params: Omit<WeilaiRegisterAccountRequest, 'baseUrl'>, fetchFn: typeof fetch,
): Promise<WeilaiAccountLoginSuccess> {
  const { email, password, verifyCode, promoCode, invitationCode } = params
  const raw = await registrationRequest(endpoint(baseUrl, '/api/v1/auth/register'), {
    email, password, verify_code: verifyCode || undefined, promo_code: promoCode || undefined, invitation_code: invitationCode || undefined,
  }, fetchFn, login, {
    code: 'WEILAI_REGISTER_FAILED', message: 'Could not register the WeiLai account. Check the registration fields and try again.',
    secrets: [password, verifyCode, promoCode, invitationCode],
  })
  return signedInAccount(raw)
}

/**
 * Sign in with an email and password.
 * @param baseUrl - Sub2API installation.
 * @param credentials - account email and password.
 * @param fetchFn - Fetch implementation.
 * @returns credentials or a pending TOTP challenge.
 */
export async function loginWeilaiAccount(
  baseUrl: string, credentials: { email: string; password: string }, fetchFn: typeof fetch = fetch,
): Promise<WeilaiAccountLogin> {
  const result = await sub2api(baseUrl, '/api/v1/auth/login', fetchFn, undefined, credentials)
  const raw = parse(z.union([challenge, login]), result, 'sign-in')
  if ('requires_2fa' in raw) return { requires2FA: true, tempToken: raw.temp_token, maskedEmail: raw.user_email_masked }
  return signedInAccount(raw)
}

/**
 * Exchange a temporary challenge and a TOTP code for account credentials.
 * @param baseUrl - installation that issued the challenge.
 * @param credentials - challenge token and six-digit code.
 * @param fetchFn - Fetch implementation.
 * @returns verified credentials and account information.
 */
export async function verifyWeilaiLogin2FA(
  baseUrl: string, credentials: { tempToken: string; totpCode: string }, fetchFn: typeof fetch = fetch,
): Promise<WeilaiAccountLoginSuccess> {
  const raw = parse(login, await sub2api(baseUrl, '/api/v1/auth/login/2fa', fetchFn, undefined, {
    temp_token: credentials.tempToken, totp_code: credentials.totpCode,
  }), '2FA sign-in')
  return signedInAccount(raw)
}

/**
 * Rotate the account access token using the refresh token.
 * @param baseUrl - installation that issued the refresh token.
 * @param refreshToken - existing account refresh token.
 * @param fetchFn - Fetch implementation.
 * @returns updated credentials.
 */
export async function refreshWeilaiJwt(baseUrl: string, refreshToken: string, fetchFn: typeof fetch = fetch): Promise<WeilaiJwt> {
  const raw = await sub2api(baseUrl, '/api/v1/auth/refresh', fetchFn, undefined, { refresh_token: refreshToken })
  return jwt(parse(tokens, raw, 'token refresh'))
}

/**
 * Read the account associated with an access token.
 * @param baseUrl - Sub2API installation.
 * @param accessToken - bearer JWT.
 * @param fetchFn - Fetch implementation.
 * @returns current account profile.
 */
export async function fetchWeilaiCurrentUser(
  baseUrl: string, accessToken: string, fetchFn: typeof fetch = fetch,
): Promise<WeilaiUserAccount> {
  return account(parse(user, await sub2api(baseUrl, '/api/v1/auth/me', fetchFn, accessToken), 'account'))
}

/**
 * List the first 100 API keys owned by the current account.
 * @param baseUrl - Sub2API installation.
 * @param accessToken - bearer JWT.
 * @param fetchFn - Fetch implementation.
 * @returns host-only key records.
 */
export async function listWeilaiApiKeys(baseUrl: string, accessToken: string, fetchFn: typeof fetch = fetch): Promise<WeilaiSecretKey[]> {
  const raw = await sub2api(baseUrl, '/api/v1/keys?page=1&page_size=100', fetchFn, accessToken)
  const page = parse(z.union([z.array(key), z.object({ items: z.array(key) })]), unwrap(raw), 'key list')
  return (Array.isArray(page) ? page : page.items).map(keyItem)
}

/**
 * Create a key under the current account.
 * @param baseUrl - Sub2API installation.
 * @param accessToken - bearer JWT.
 * @param params - display name and optional group binding.
 * @param fetchFn - Fetch implementation.
 * @returns the new host-only key.
 */
export async function createWeilaiApiKey(
  baseUrl: string, accessToken: string, params: { name: string; groupId?: WeilaiGroupId | undefined }, fetchFn: typeof fetch = fetch,
): Promise<WeilaiSecretKey> {
  const raw = await sub2api(baseUrl, '/api/v1/keys', fetchFn, accessToken, { name: params.name, group_id: params.groupId })
  return keyItem(parse(key, raw, 'created key'))
}

/**
 * Read model plaza groups available to the current viewer.
 * @param baseUrl - Sub2API installation.
 * @param fetchFn - Fetch implementation.
 * @param accessToken - optional account JWT for exclusive groups.
 * @returns model plaza groups in display order.
 */
export async function fetchWeilaiModelPlaza(
  baseUrl: string, fetchFn: typeof fetch = fetch, accessToken?: string,
): Promise<WeilaiModelPlazaGroup[]> {
  const raw = await sub2api(baseUrl, '/api/v1/model-plaza', fetchFn, accessToken)
  const payload = parse(z.union([z.array(plazaGroup), z.object({ groups: z.array(plazaGroup) })]), raw, 'model plaza')
  return (Array.isArray(payload) ? payload : payload.groups).map(item => ({
    id: brandNumber<WeilaiGroupId>(item.id), name: item.name, platform: item.platform, description: item.description ?? undefined,
    models: (item.models ?? []).map(modelItem),
  }))
}

/**
 * Read the OpenAI-compatible model list using one exact API key.
 * @param baseUrl - Sub2API installation.
 * @param apiKey - key used for this listing and subsequent inference.
 * @param fetchFn - Fetch implementation.
 * @returns models advertised to this key.
 */
export async function fetchWeilaiGatewayModels(baseUrl: string, apiKey: string, fetchFn: typeof fetch = fetch): Promise<WeilaiModel[]> {
  const raw = await requestWeilaiJson(fetchFn, endpoint(baseUrl, '/v1/models'), { headers: auth(apiKey) })
  return parse(z.array(model), unwrap(raw), 'model listing').map(modelItem)
}

/**
 * Filter account keys to active, unexpired credentials with remaining quota.
 * @param keys - host-only key records.
 * @returns usable keys in input order.
 */
export function getUsableWeilaiKeys(keys: readonly WeilaiSecretKey[]): WeilaiSecretKey[] {
  const now = Date.now()
  return keys.filter(key => key.status === 'active' && key.key.trim().length > 0
    && (key.expiresAt === undefined || Date.parse(key.expiresAt) > now)
    && (!key.quota || (key.quotaUsed ?? 0) < key.quota))
}

/**
 * Identify a model that generates images rather than chat text.
 * @param modelId - upstream model id.
 * @returns whether the id belongs to an image generation family.
 */
export function isWeilaiImageModelId(modelId: string): boolean {
  return /(?:^|\/)(?:gpt-image-|dall-e-|imagen-|flux(?:[.-]|$)|grok-imagine-image)/i.test(modelId)
    || /gemini-.*(?:image|nano-banana)|^nano-banana/i.test(modelId)
}

/**
 * Identify an image-only group by its display label.
 * @param label - group name, or key name when the key has no group.
 * @returns whether the label identifies an image generation group.
 */
export { isWeilaiImageOnlyGroup } from './types.ts'

/**
 * Suggest separate chat and image keys from the usable account keys.
 * @param keys - host-only account key records.
 * @returns preferred chat and image keys, if present.
 */
export function pickDefaultWeilaiKeys(keys: readonly WeilaiSecretKey[]): {
  chat?: WeilaiSecretKey | undefined
  image?: WeilaiSecretKey | undefined
} {
  const usable = getUsableWeilaiKeys(keys)
  return {
    chat: usable.find(key => !isWeilaiImageOnlyGroup(key.groupName ?? key.group?.name ?? key.name)),
    image: usable.find(key => isWeilaiImageOnlyGroup(key.groupName ?? key.group?.name ?? key.name)),
  }
}

/** Chat capacity and supported inputs for an upstream model. */
export interface WeilaiModelSpecs {
  contextWindow: number
  maxTokens: number
  input: ('text' | 'image')[]
  reasoning: boolean
}

const modelFamilies: readonly [
  pattern: RegExp, contextWindow: number, maxTokens: number, vision: boolean | RegExp, reasoning: boolean | RegExp,
][] = [
  [/^deepseek-(?:v4|flash)/i, 1_000_000, 65_536, false, true],
  [/^deepseek-/i, 128_000, 32_768, false, /r1|reasoner/i],
  [/^gemini-(?:2\.5|[3-9])/i, 1_048_576, 65_536, true, true],
  [/^gemini-2\.0/i, 1_048_576, 8_192, true, false],
  [/^gpt-(?:5\.6|[6-9])/i, 1_000_000, 65_536, true, true],
  [/^(?:gpt-5|codex-)/i, 400_000, 65_536, true, true],
  [/^gpt-4\.1/i, 1_047_576, 32_768, true, false],
  [/^o[134]/i, 200_000, 65_536, true, true],
  [/^gpt-4o/i, 128_000, 16_384, true, false],
  [/^claude-/i, 200_000, 64_000, true, true],
  [/^glm-5/i, 200_000, 32_768, false, true],
  [/^glm-4/i, 128_000, 16_384, false, false],
  [/^kimi-k[23]/i, 262_144, 32_768, /^kimi-k3/i, true],
  [/^moonshot-/i, 128_000, 16_384, false, false],
  [/^minimax-m[2-9]/i, 204_800, 32_768, false, true],
  [/^grok-4/i, 256_000, 32_768, true, true],
  [/^grok-3/i, 131_072, 16_384, false, true],
  [/^qwen3/i, 262_144, 32_768, false, true],
  [/^qwen/i, 131_072, 16_384, false, false],
]

/**
 * Resolve capacity and modalities for the model families served by WeiLai.
 * @param modelId - upstream model id.
 * @param platform - optional upstream platform, used for otherwise unidentified Anthropic aliases.
 * @param advertisedContext - positive context window reported by the upstream catalog, when present.
 * @returns context, output limit, inputs and reasoning capability.
 */
export function resolveWeilaiModelSpecs(modelId: string, platform?: string, advertisedContext?: number): WeilaiModelSpecs {
  const family = modelFamilies.find(([pattern]) => pattern.test(modelId))
  const [, contextWindow, maxTokens, vision, reasoning] =
    family ?? [undefined, 128_000, 16_384, platform?.toLowerCase() === 'anthropic', false]
  const supportsVision = vision instanceof RegExp ? vision.test(modelId) : vision
  return {
    contextWindow: advertisedContext ?? contextWindow, maxTokens, input: supportsVision ? ['text', 'image'] : ['text'],
    reasoning: reasoning instanceof RegExp ? reasoning.test(modelId) : reasoning,
  }
}
