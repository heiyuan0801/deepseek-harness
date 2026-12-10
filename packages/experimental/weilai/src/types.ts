/** Browser-safe WeiLai.Chat API types and display helpers. */
import type { BrandedNumber } from '@deepseek-ai/dsh-brand'

/** Default WeiLai installation. */
export const WEILAI_DEFAULT_BASE_URL = 'https://weilai.chat'
/** Display name for the direct API key route. */
export const WEILAI_SITE_NAME = 'WeiLai.Chat'
/** Host HTTP route prefix. */
export const WEILAI_API_PREFIX = '/weilai/api'
/** Prefix reserved for WeiLai LLM route ids. */
export const WEILAI_ROUTE_PREFIX = 'weilai-'
/** Maximum bytes of a source image or mask. */
export const WEILAI_IMAGE_MAX_BYTES = 32 * 1024 * 1024
/** Fallback image model suggestions for installations without image discovery. */
export const WEILAI_DEFAULT_IMAGE_MODELS = [
  'gpt-image-2.5-flare', 'gpt-image-1.5', 'gpt-image-1', 'dall-e-3', 'gemini-3.1-flash-image', 'grok-imagine-image-2.0',
] as const

/** Account sign-in or a directly supplied gateway key. */
export type WeilaiLoginMode = 'account' | 'api_key'
/** Key identity assigned by Sub2API. */
export type WeilaiKeyId = BrandedNumber<'WeilaiKeyId'>
/** Group identity assigned by Sub2API. */
export type WeilaiGroupId = BrandedNumber<'WeilaiGroupId'>
/** Account identity assigned by Sub2API. */
export type WeilaiUserId = BrandedNumber<'WeilaiUserId'>

/** User profile fields approved for the browser. */
export interface WeilaiUserAccount {
  id: WeilaiUserId
  email: string
  username?: string | undefined
  balance?: number | undefined
  role?: string | undefined
}

/** Group displayed on a key and used to match its model catalog. */
export interface WeilaiKeyGroup {
  id: WeilaiGroupId
  name: string
  platform: string
}

/** Key metadata safe to return to the browser. */
export interface WeilaiApiKeyItem {
  id: WeilaiKeyId
  name: string
  maskedKey: string
  status: string
  groupId?: WeilaiGroupId | undefined
  groupName?: string | undefined
  platform?: string | undefined
  group?: WeilaiKeyGroup | undefined
  expiresAt?: string | undefined
  quota?: number | undefined
  quotaUsed?: number | undefined
}

/** Host-only API key record. */
export type WeilaiSecretKey = Omit<WeilaiApiKeyItem, 'maskedKey'> & { key: string }

/** Account credentials and the last successfully fetched key list. */
export interface WeilaiAccountConfig {
  previousDefault?: WeilaiPreviousDefault | undefined
  mode: 'account'
  baseUrl: string
  accessToken: string
  refreshToken?: string | undefined
  user: WeilaiUserAccount
  keys: WeilaiSecretKey[]
  defaultChatKeyId?: WeilaiKeyId | undefined
  defaultImageKeyId?: WeilaiKeyId | undefined
  defaultImageModel?: string | undefined
}

/** Direct gateway sign-in credential. */
export interface WeilaiApiKeyConfig {
  previousDefault?: WeilaiPreviousDefault | undefined
  mode: 'api_key'
  baseUrl: string
  apiKey: string
  imageApiKey?: string | undefined
  defaultImageModel?: string | undefined
}

/** Sign-in record readable only by the Host. */
export type WeilaiStoredConfig = WeilaiAccountConfig | WeilaiApiKeyConfig

/** Browser projection of sign-in state with masked credentials. */
export type WeilaiPublicConfig =
  | { mode: 'api_key'; baseUrl: string; maskedApiKey: string; maskedImageApiKey?: string | undefined; defaultImageModel?: string | undefined }
  | {
    mode: 'account'
    baseUrl: string
    user: WeilaiUserAccount
    keys: WeilaiApiKeyItem[]
    defaultChatKeyId?: WeilaiKeyId | undefined
    defaultImageKeyId?: WeilaiKeyId | undefined
    defaultImageModel?: string | undefined
  }

/** Credentials submitted by a direct gateway sign-in. */
export interface WeilaiApiKeyLogin {
  baseUrl?: string | undefined
  apiKey: string
  imageApiKey?: string | undefined
  defaultImageModel?: string | undefined
}

/** Omitted preferences remain unchanged; null resets the preference. */
export interface WeilaiKeyPreferences {
  chatKeyId?: WeilaiKeyId | null | undefined
  imageKeyId?: WeilaiKeyId | null | undefined
  defaultImageModel?: string | null | undefined
}

/** A new account key and its optional group. */
export interface WeilaiCreateKey {
  name: string
  groupId?: WeilaiGroupId | undefined
}

/** Account keys and the groups available to the key form. */
export interface WeilaiKeyDirectory {
  keys: WeilaiApiKeyItem[]
  groups: WeilaiKeyGroup[]
}

/** Model advertised by a key or model plaza group. */
export interface WeilaiModel {
  id: string
  name?: string | undefined
  platform?: string | undefined
  /** Context window advertised by the upstream catalog, in tokens. */
  contextWindow?: number | undefined
}

/** Model plaza group with its advertised models. */
export interface WeilaiModelPlazaGroup extends WeilaiKeyGroup {
  description?: string | undefined
  models: WeilaiModel[]
}

/** Public site identity, authentication flags and navigation metadata. */
export interface WeilaiPublicSettings {
  siteName: string
  siteSubtitle?: string | undefined
  version?: string | undefined
  apiBaseUrl?: string | undefined
  totpEnabled: boolean
  registrationEnabled: boolean
  emailVerifyEnabled: boolean
  promoCodeEnabled: boolean
  invitationCodeEnabled: boolean
  contactInfo?: string | undefined
  customEndpoints: readonly Record<string, unknown>[]
  customMenuItems: readonly Record<string, unknown>[]
}

/** Site and email address for a registration verification code. */
export interface WeilaiSendVerifyCodeRequest {
  baseUrl?: string | undefined
  email: string
}

/** Verification delivery message and resend delay in seconds. */
export interface WeilaiSendVerifyCodeResult {
  message: string
  countdown: number
}

/** New account credentials and any registration codes required by the site. */
export interface WeilaiRegisterAccountRequest extends WeilaiSendVerifyCodeRequest {
  password: string
  verifyCode?: string | undefined
  promoCode?: string | undefined
  invitationCode?: string | undefined
}

/** Chat route and the raw model ids it offers. */
export interface WeilaiGroupSummary {
  provider: string
  displayName: string
  keyId?: WeilaiKeyId | undefined
  models: string[]
}

/** A specialist's instructions and optional subagent model selection. */
export interface WeilaiCollabRole {
  id: string
  name: string
  description: string
  enabled: boolean
  provider?: string | undefined
  model?: string | undefined
  reasoningEffort?: string | undefined
}

/** Owner preferences for specialist delegation. */
export interface WeilaiCollabConfig {
  enabled: boolean
  autoTeamMode: boolean
  roles: WeilaiCollabRole[]
}

/** Saved collaboration preferences and the active WeiLai chat routes. */
export interface WeilaiCollabStateResponse {
  config: WeilaiCollabConfig
  availableRoutes: WeilaiGroupSummary[]
}

/** Default model selection suitable for the Host model settings. */
export interface WeilaiModelSelection {
  provider: string
  model: string
}

/** Host default selection before WeiLai sign-in changed it. */
export interface WeilaiPreviousDefault extends WeilaiModelSelection {
  reasoningEffort?: string | undefined
}

/** Owner-facing status of sign-in and the active chat catalog. */
export interface WeilaiStatusResponse {
  config: WeilaiPublicConfig | null
  groups: WeilaiGroupSummary[]
  restoring?: true | undefined
  defaultSelection?: WeilaiModelSelection | undefined
  error?: { code: string; message: string } | undefined
}

/** Account sign-in result or an opaque handle for the next TOTP step. */
export type WeilaiAccountSignInResult = WeilaiStatusResponse | { requires2FA: true; tempToken: string; maskedEmail?: string | undefined }

/** Parameters supported by the WeiLai image generation endpoint. */
export interface WeilaiImageGenerationRequest {
  model: string
  prompt: string
  size?: string | undefined
  aspectRatio?: string | undefined
  quality?: string | undefined
  /** Number of images requested, from 1 through 4. Defaults to 1. */
  n?: number | undefined
}

/** Parameters supported by WeiLai image editing. */
export interface WeilaiImageEditRequest extends WeilaiImageGenerationRequest {
  image: string
  mask?: string | undefined
}

/** A generated PNG saved by the Host. */
export interface WeilaiImageGenerationResult {
  filePath: string
  filename: string
  previewUrl: string
  revisedPrompt?: string | undefined
}

/** Saved PNGs in upstream order, with the first PNG also exposed at the top level. */
export interface WeilaiImageBatchResult extends WeilaiImageGenerationResult {
  items: WeilaiImageGenerationResult[]
}

/** A saved PNG and the request metadata visible in the owner's image history. */
export interface WeilaiImageHistoryEntry extends WeilaiImageGenerationResult {
  id: string
  mode: 'generate' | 'edit'
  model: string
  prompt: string
  size?: string | undefined
  aspectRatio?: string | undefined
  quality?: string | undefined
  createdAt: number
}

/** An edited PNG saved by the Host. */
export type WeilaiImageEditResult = WeilaiImageGenerationResult

/** Transport used by a paired mobile device. */
export type WeilaiRemoteVia = 'lan' | 'relay'

/** Outbound relay tunnel connection status. */
export type WeilaiRemoteRelayStatus = 'disabled' | 'unconfigured' | 'connecting' | 'connected' | 'error'

/** A mobile client authorized to access this desktop host remotely. */
export interface WeilaiRemotePairedDevice {
  id: string
  name: string
  via: WeilaiRemoteVia
  createdAt: string
  lastSeenAt: string
}

/** QR pairing payload encoded for the 未来Ai mobile app. */
export interface WeilaiRemotePairingPayload {
  v: 1
  deviceId: string
  deviceName: string
  code: string
  relayUrl?: string | undefined
  lanUrls: string[]
}

/** Browser-safe remote access status returned to the desktop settings UI. */
export interface WeilaiRemotePublicState {
  enabled: boolean
  deviceId: string
  deviceName: string
  pairingCode: string
  lanEnabled: boolean
  lanPort: number
  lanActivePort?: number | undefined
  lanUrls: string[]
  lanError?: string | undefined
  relayEnabled: boolean
  relayUrl: string
  hasRelaySecret: boolean
  relayStatus: WeilaiRemoteRelayStatus
  relayError?: string | undefined
  pairedDevices: WeilaiRemotePairedDevice[]
  pairingPayload: WeilaiRemotePairingPayload
  directPairUrl?: string | undefined
}

/** Partial update accepted by `POST /weilai/api/remote`. */
export interface WeilaiRemoteUpdateRequest {
  enabled?: boolean | undefined
  deviceName?: string | undefined
  lanEnabled?: boolean | undefined
  lanPort?: number | undefined
  relayEnabled?: boolean | undefined
  relayUrl?: string | undefined
  relaySecret?: string | undefined
}

/**
 * Normalize an optional remote relay server URL.
 * @param input - user-provided HTTP(S) relay server URL or empty string.
 * @returns normalized origin+path without trailing slash, or empty string when blank.
 */
export function normalizeWeilaiRelayUrl(input?: string): string {
  const trimmed = input?.trim() ?? ''
  if (!trimmed) return ''
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  const url = new URL(withScheme)
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.search || url.hash) {
    throw new TypeError('Enter an HTTP or HTTPS relay server URL without credentials, query, or fragment.')
  }
  return url.origin + url.pathname.replace(/\/+$/, '')
}

/**
 * Match image-only group markers in a display label.
 * @param label - group or key name.
 * @returns whether it identifies an image-only group.
 */
export function isWeilaiImageOnlyGroup(label: string): boolean {
  return /(?:image|images|绘图|画图|生图|文生图|图像|绘画|图片)/iu.test(label)
}

/**
 * Normalize a gateway's HTTP origin or path prefix, discarding a trailing OpenAI API version segment.
 * @param input - site URL, optionally ending in `/v1`; blank uses the public installation.
 * @returns the base URL without trailing slashes.
 * @throws TypeError when the URL has unsupported components or an invalid scheme.
 */
export function normalizeWeilaiBaseUrl(input?: string): string {
  const url = new URL(input?.trim() || WEILAI_DEFAULT_BASE_URL)
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.search || url.hash) {
    throw new TypeError('Enter an HTTP or HTTPS site URL without credentials, query, or fragment.')
  }
  const pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')
  return url.origin + pathname
}

/**
 * Mask a secret for display, including short keys.
 * @param key - gateway API key or undefined.
 * @returns a mask with at most the final four characters visible.
 */
export function maskWeilaiApiKey(key?: string): string {
  if (!key) return ''
  return key.length > 8 ? `••••${key.slice(-4)}` : '••••'
}

/**
 * Format a model display label with its group.
 * @param groupName - optional chat group display name.
 * @param modelId - raw upstream model identifier.
 * @returns a label for display only.
 */
export function formatWeilaiGroupModelLabel(groupName: string | undefined, modelId: string): string {
  return groupName ? `${groupName} · ${modelId}` : modelId
}
