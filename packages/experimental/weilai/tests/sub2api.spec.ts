import { describe, expect, it, vi } from 'vitest'
import { brandNumber } from '@deepseek-ai/dsh-brand'
import {
  createWeilaiApiKey, fetchWeilaiCurrentUser, fetchWeilaiGatewayModels, fetchWeilaiModelPlaza, fetchWeilaiPublicSettings,
  getUsableWeilaiKeys, listWeilaiApiKeys, loginWeilaiAccount, pickDefaultWeilaiKeys, refreshWeilaiJwt, registerWeilaiAccount,
  requestWeilaiJson, resolveWeilaiModelSpecs,
  sendWeilaiVerifyCode, verifyWeilaiLogin2FA,
} from '../src/sub2api.ts'
import { normalizeWeilaiBaseUrl } from '../src/types.ts'
import type { WeilaiGroupId, WeilaiKeyId } from '../src/types.ts'

const site = 'https://gateway.example'
const user = { id: 1, email: 'person@example.test', balance: 10 }
const tokens = { access_token: 'access-fixture', refresh_token: 'refresh-fixture' }
const key = { id: 2, name: 'My key', key: 'sk-secret-fixture', status: 'active', group_id: 3,
  group: { id: 3, name: 'DeepSeek cluster', platform: 'deepseek' } }

function upstream(value: unknown) {
  return vi.fn<typeof fetch>().mockImplementation(async () => Response.json(value))
}

describe('Sub2API requests', () => {
  it('normalizes gateway origins and preserves installation prefixes', () => {
    expect(normalizeWeilaiBaseUrl('  https://gateway.example/sub/v1/// ')).toBe(`${site}/sub`)
    expect(normalizeWeilaiBaseUrl()).toBe('https://weilai.chat')
    expect(() => normalizeWeilaiBaseUrl('https://secret@gateway.example')).toThrow(TypeError)
  })

  it('projects the requested public settings from a Sub2API envelope', async () => {
    const fetchFn = upstream({ code: 0, data: {
      site_name: 'WeiLai.Chat', site_subtitle: 'Gateway', version: '1.2.3', api_base_url: site, totp_enabled: true,
      registration_enabled: false, email_verify_enabled: true, promo_code_enabled: true, invitation_code_enabled: true,
      contact_info: 'Owner', custom_endpoints: [{ url: site }], custom_menu_items: [{ name: 'Quickstart' }],
    } })
    expect(await fetchWeilaiPublicSettings(site, fetchFn)).toEqual({
      siteName: 'WeiLai.Chat', siteSubtitle: 'Gateway', version: '1.2.3', apiBaseUrl: site, totpEnabled: true,
      registrationEnabled: false, emailVerifyEnabled: true, promoCodeEnabled: true, invitationCodeEnabled: true,
      contactInfo: 'Owner', customEndpoints: [{ url: site }], customMenuItems: [{ name: 'Quickstart' }],
    })
    expect(fetchFn).toHaveBeenCalledWith(`${site}/api/v1/settings/public`, expect.objectContaining({ redirect: 'error' }))
  })

  it('supplies registration defaults for installations that omit the flags', async () => {
    expect(await fetchWeilaiPublicSettings(site, upstream({}))).toMatchObject({
      registrationEnabled: true, emailVerifyEnabled: false, promoCodeEnabled: false, invitationCodeEnabled: false,
    })
  })

  it('sends a verification email and reads both wrapped and direct countdowns', async () => {
    const fetchFn = upstream({ code: 0, data: { message: 'Sent', countdown: 90 } })
    expect(await sendWeilaiVerifyCode(site, user.email, fetchFn)).toEqual({ message: 'Sent', countdown: 90 })
    expect(fetchFn).toHaveBeenCalledWith(`${site}/api/v1/auth/send-verify-code`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: user.email }), redirect: 'error',
    })
    fetchFn.mockResolvedValueOnce(Response.json({ message: 'Sent' }))
    expect(await sendWeilaiVerifyCode(site, user.email, fetchFn)).toEqual({ message: 'Sent', countdown: 60 })
  })

  it('preserves a verification rejection message and reports malformed or unavailable responses', async () => {
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ code: 429, message: 'Wait before requesting another code.' }, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ code: 101, message: 'Email verification is disabled.' }))
      .mockResolvedValueOnce(Response.json({ message: 'Bad countdown', countdown: -1 }))
      .mockRejectedValueOnce(new Error('private network detail'))
    await expect(sendWeilaiVerifyCode(site, user.email, fetchFn)).rejects.toMatchObject({
      status: 429, code: 'WEILAI_VERIFY_CODE_FAILED', message: 'Wait before requesting another code.',
    })
    await expect(sendWeilaiVerifyCode(site, user.email, fetchFn)).rejects.toMatchObject({
      code: 'WEILAI_VERIFY_CODE_FAILED', message: 'Email verification is disabled.',
    })
    for (const _attempt of [0, 1]) {
      await expect(sendWeilaiVerifyCode(site, user.email, fetchFn)).rejects.toMatchObject({
        status: 502, code: 'WEILAI_VERIFY_CODE_FAILED', message: 'Could not send the WeiLai verification code. Try again.',
      })
    }
  })

  it('registers with the configured codes and decodes the issued account credentials', async () => {
    const fetchFn = upstream({ code: 0, data: { ...tokens, user } })
    const credentials = { email: user.email, password: 'password-fixture' }
    const codes = { verifyCode: '012345', promoCode: 'promo-fixture', invitationCode: 'invite-fixture' }
    expect(await registerWeilaiAccount(site, { ...credentials, ...codes }, fetchFn)).toEqual({
      requires2FA: false, accessToken: tokens.access_token, refreshToken: tokens.refresh_token, user,
    })
    expect(fetchFn).toHaveBeenCalledWith(`${site}/api/v1/auth/register`, expect.objectContaining({
      method: 'POST', body: JSON.stringify({
        ...credentials, verify_code: codes.verifyCode, promo_code: codes.promoCode, invitation_code: codes.invitationCode,
      }),
    }))
    fetchFn.mockResolvedValueOnce(Response.json({ access_token: tokens.access_token, user }))
    expect(await registerWeilaiAccount(site, { ...credentials, verifyCode: '' }, fetchFn)).toMatchObject({
      accessToken: tokens.access_token, refreshToken: undefined, user,
    })
    expect(fetchFn).toHaveBeenLastCalledWith(`${site}/api/v1/auth/register`, expect.objectContaining({ body: JSON.stringify(credentials) }))
  })

  it('reports account rejections without reflecting submitted secrets', async () => {
    const credentials = { email: user.email, password: 'password-fixture' }
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ message: 'Email is already registered.' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ message: `Invalid password: ${credentials.password}` }, { status: 400 }))
      .mockResolvedValueOnce(new Response('Internal details', { status: 503 }))
    await expect(registerWeilaiAccount(site, credentials, fetchFn)).rejects.toMatchObject({
      status: 409, code: 'WEILAI_REGISTER_FAILED', message: 'Email is already registered.',
    })
    await expect(registerWeilaiAccount(site, credentials, fetchFn)).rejects.toMatchObject({
      status: 400, code: 'WEILAI_REGISTER_FAILED', message: 'Could not register the WeiLai account. Check the registration fields and try again.',
    })
    await expect(registerWeilaiAccount(site, credentials, fetchFn)).rejects.toMatchObject({
      status: 502, code: 'WEILAI_REGISTER_FAILED',
    })
  })

  it('signs in with the account email and password', async () => {
    const fetchFn = upstream({ code: 0, data: { ...tokens, user } })
    const credentials = { email: user.email, password: 'password-fixture' }
    expect(await loginWeilaiAccount(site, credentials, fetchFn)).toMatchObject({
      requires2FA: false, accessToken: tokens.access_token, refreshToken: tokens.refresh_token, user,
    })
    expect(fetchFn).toHaveBeenCalledWith(`${site}/api/v1/auth/login`, expect.objectContaining({
      method: 'POST', body: JSON.stringify(credentials),
    }))
  })

  it('returns a challenge and uses the exact Sub2API TOTP input names', async () => {
    const fetchFn = upstream({ data: { requires_2fa: true, temp_token: 'challenge-fixture', user_email_masked: 'p***@example.test' } })
    expect(await loginWeilaiAccount(site, { email: user.email, password: 'password' }, fetchFn)).toEqual({
      requires2FA: true, tempToken: 'challenge-fixture', maskedEmail: 'p***@example.test',
    })
    fetchFn.mockImplementationOnce(async () => Response.json({ data: { ...tokens, user } }))
    expect(await verifyWeilaiLogin2FA(site, { tempToken: 'challenge-fixture', totpCode: '012345' }, fetchFn))
      .toMatchObject({ requires2FA: false, accessToken: tokens.access_token })
    expect(fetchFn).toHaveBeenLastCalledWith(`${site}/api/v1/auth/login/2fa`, expect.objectContaining({
      method: 'POST', body: '{"temp_token":"challenge-fixture","totp_code":"012345"}',
    }))
  })

  it('rotates credentials and uses the new JWT to read the account', async () => {
    const fetchFn = upstream({ code: 0, data: tokens })
    const result = await refreshWeilaiJwt(site, 'old-refresh', fetchFn)
    expect(result).toEqual({ accessToken: tokens.access_token, refreshToken: tokens.refresh_token })
    expect(fetchFn).toHaveBeenCalledWith(`${site}/api/v1/auth/refresh`, expect.objectContaining({
      method: 'POST', body: '{"refresh_token":"old-refresh"}',
    }))
    fetchFn.mockImplementationOnce(async () => Response.json({ data: { ...user, api_keys: [key] } }))
    expect(await fetchWeilaiCurrentUser(site, result.accessToken, fetchFn)).toEqual(user)
    expect(fetchFn).toHaveBeenLastCalledWith(`${site}/api/v1/auth/me`, expect.objectContaining({
      headers: { authorization: 'Bearer access-fixture' },
    }))
  })

  const keyListPayloads = [[key], { items: [key] }, { data: { items: [key] } }, { code: 0, data: { data: { items: [key] } } }]
  it.each(keyListPayloads.map(payload => ({ payload })))(
    'reads key records from a supported list response %#', async ({ payload }) => {
      const fetchFn = upstream(payload)
      expect(await listWeilaiApiKeys(site, 'jwt', fetchFn)).toEqual([expect.objectContaining({
        id: 2, key: key.key, groupId: 3, groupName: 'DeepSeek cluster', platform: 'deepseek',
      })])
      expect(fetchFn).toHaveBeenCalledWith(`${site}/api/v1/keys?page=1&page_size=100`, expect.objectContaining({
        headers: { authorization: 'Bearer jwt' },
      }))
    },
  )

  it('creates a group-bound key', async () => {
    const fetchFn = upstream({ data: key })
    expect(await createWeilaiApiKey(site, 'jwt', { name: key.name, groupId: brandNumber<WeilaiGroupId>(3) }, fetchFn))
      .toMatchObject({ id: 2, groupId: 3 })
    expect(fetchFn).toHaveBeenCalledWith(`${site}/api/v1/keys`, expect.objectContaining({
      method: 'POST', body: '{"name":"My key","group_id":3}',
      headers: { authorization: 'Bearer jwt', 'content-type': 'application/json' },
    }))
  })

  it('reads named plaza models and lists gateway models with the gateway credential', async () => {
    const fetchFn = upstream({ data: { groups: [{
      ...key.group, models: [{ name: 'deepseek-v4.1-flash', platform: 'deepseek', context_window: 500_000 }],
    }] } })
    expect(await fetchWeilaiModelPlaza(site, fetchFn, 'jwt')).toMatchObject([
      { ...key.group, models: [{ id: 'deepseek-v4.1-flash', platform: 'deepseek', contextWindow: 500_000 }] },
    ])
    expect(fetchFn).toHaveBeenCalledWith(`${site}/api/v1/model-plaza`, expect.objectContaining({
      headers: { authorization: 'Bearer jwt' },
    }))
    fetchFn.mockImplementationOnce(async () => Response.json({ data: [
      { id: 'deepseek-chat', context_window: 256_000, context_length: 192_000 },
      { id: 'deepseek-v4.1-flash', context_window: 0, context_length: 192_000 },
      { id: 'claude-sonnet-4.6', context_window: '1000000', context_length: -1 },
    ] }))
    expect(await fetchWeilaiGatewayModels(site, key.key, fetchFn)).toEqual([
      { id: 'deepseek-chat', contextWindow: 256_000 },
      { id: 'deepseek-v4.1-flash', contextWindow: 192_000 },
      { id: 'claude-sonnet-4.6' },
    ])
    expect(fetchFn).toHaveBeenLastCalledWith(`${site}/v1/models`, expect.objectContaining({
      headers: { authorization: `Bearer ${key.key}` },
    }))
  })

  it('rejects expired, disabled, exhausted and empty-secret keys when selecting defaults', () => {
    const record = { id: brandNumber<WeilaiKeyId>(2), name: 'Chat', key: key.key, status: 'active' }
    const image = { ...record, id: brandNumber<WeilaiKeyId>(3), name: '生图专用' }
    const keys = [
      { ...record, status: 'disabled' }, { ...record, key: '' }, { ...record, expiresAt: '2020-01-01T00:00:00Z' },
      { ...record, quota: 1, quotaUsed: 1 }, image, record,
    ]
    expect(getUsableWeilaiKeys(keys)).toEqual([image, record])
    expect(pickDefaultWeilaiKeys(keys)).toEqual({ chat: record, image })
  })

  it('cancels a response that exceeds the requested byte limit', async () => {
    const cancel = vi.fn()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"data":[]}')) },
      cancel,
    })
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response(stream))
    await expect(requestWeilaiJson(fetchFn, site, undefined, 4)).rejects.toMatchObject({ code: 'WEILAI_UPSTREAM_TOO_LARGE' })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('redacts upstream error bodies and identifies malformed successful payloads', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ message: 'sensitive' }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ data: { invalid: true } }))
    await expect(fetchWeilaiCurrentUser(site, 'jwt', fetchFn)).rejects.toMatchObject({
      status: 401, code: 'WEILAI_UPSTREAM', message: 'WeiLai API returned HTTP 401.',
    })
    await expect(fetchWeilaiCurrentUser(site, 'jwt', fetchFn)).rejects.toMatchObject({ status: 502, code: 'WEILAI_UPSTREAM_DATA' })
  })
})

describe('WeiLai model capabilities', () => {
  it.each([
    ['deepseek-v4-pro', 1_000_000, 65_536, false, true],
    ['deepseek-v4.1-flash', 1_000_000, 65_536, false, true],
    ['deepseek-flash', 1_000_000, 65_536, false, true],
    ['deepseek-chat', 128_000, 32_768, false, false],
    ['deepseek-v3.2', 128_000, 32_768, false, false],
    ['deepseek-r1-distill', 128_000, 32_768, false, true],
    ['deepseek-reasoner', 128_000, 32_768, false, true],
    ['gemini-3.1-pro', 1_048_576, 65_536, true, true],
    ['gemini-2.5-flash', 1_048_576, 65_536, true, true],
    ['gemini-2.0-flash', 1_048_576, 8_192, true, false],
    ['kimi-k3', 262_144, 32_768, true, true],
    ['kimi-k2.5', 262_144, 32_768, false, true],
    ['moonshot-v1-128k', 128_000, 16_384, false, false],
    ['glm-5.3', 200_000, 32_768, false, true],
    ['glm-4.7', 128_000, 16_384, false, false],
    ['minimax-m4', 204_800, 32_768, false, true],
    ['minimax-m2', 204_800, 32_768, false, true],
    ['gpt-5.6', 1_000_000, 65_536, true, true],
    ['gpt-6', 1_000_000, 65_536, true, true],
    ['codex-next', 400_000, 65_536, true, true],
    ['gpt-5.4', 400_000, 65_536, true, true],
    ['gpt-4.1', 1_047_576, 32_768, true, false],
    ['o3', 200_000, 65_536, true, true],
    ['gpt-4o', 128_000, 16_384, true, false],
    ['grok-4.5', 256_000, 32_768, true, true],
    ['grok-3', 131_072, 16_384, false, true],
    ['claude-sonnet-4-6', 200_000, 64_000, true, true],
    ['claude-opus-5', 200_000, 64_000, true, true],
    ['claude-sonnet-4-5', 200_000, 64_000, true, true],
    ['qwen3.5-plus', 262_144, 32_768, false, true],
    ['qwen2.5', 131_072, 16_384, false, false],
    ['custom-next', 128_000, 16_384, false, false],
  ] as const)('%s resolves capacity, vision and reasoning', (id, contextWindow, maxTokens, vision, reasoning) => {
    expect(resolveWeilaiModelSpecs(id)).toEqual({ contextWindow, maxTokens, input: vision ? ['text', 'image'] : ['text'], reasoning })
  })
})
