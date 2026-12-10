import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import DefaultModel from '@deepseek-ai/dsh-agent-default-model'
import { brandNumber } from '@deepseek-ai/dsh-brand'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { expect, it, onTestFinished, vi } from 'vitest'
import { WeilaiAuth } from '../src/auth.ts'
import { WeilaiAuthStore } from '../src/store.ts'
import type { WeilaiAccountConfig, WeilaiGroupId, WeilaiKeyId, WeilaiUserId } from '../src/types.ts'

const baseUrl = 'https://gateway.example'
const member = { id: brandNumber<WeilaiUserId>(1), email: 'owner@example.test' }
const group = { id: brandNumber<WeilaiGroupId>(10), name: 'DeepSeek', platform: 'openai' }
const workingKey = { id: brandNumber<WeilaiKeyId>(20), name: 'Chat', status: 'active', key: 'private-chat-1234' }
const oldAccount: WeilaiAccountConfig = {
  mode: 'account', baseUrl, user: member, accessToken: 'old-access', refreshToken: 'old-refresh',
  keys: [{ ...workingKey, groupId: group.id }],
}
const flash = 'deepseek-v4.1-flash'

async function setup(fetchFn: typeof fetch) {
  const directory = await mkdtemp(join(tmpdir(), 'weilai-auth-'))
  const ctx = new Context()
  const lifecycle = new AbortController()
  const store = new WeilaiAuthStore(join(directory, 'auth.json'))
  const auth = new WeilaiAuth(ctx, store, fetchFn, lifecycle.signal)
  onTestFinished(async () => {
    lifecycle.abort()
    await auth.dispose()
    await ctx.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await ctx.plugin(LlmRuntime)
  return { auth, store, ctx }
}

it('restores a stored account, persists a rotated refresh token, and withdraws its routes on logout', async () => {
  const received: string[] = []
  const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const bearer = new Headers(init?.headers).get('authorization')
    received.push(`${url.pathname} ${bearer}`)
    switch (url.pathname) {
      case '/api/v1/auth/me':
        if (bearer === 'Bearer old-access') return new Response(null, { status: 401 })
        return Response.json({ data: { ...member, balance: 18 } })
      case '/api/v1/auth/refresh':
        expect(init?.body).toBe('{"refresh_token":"old-refresh"}')
        return Response.json({ data: { access_token: 'new-access', refresh_token: 'new-refresh' } })
      case '/api/v1/keys':
        return Response.json({ data: { items: [{ ...workingKey, group_id: group.id, group }] } })
      case '/api/v1/model-plaza':
        return Response.json({ data: { groups: [{ ...group, models: [{ name: flash }] }] } })
      default:
        throw new Error('Unexpected upstream path')
    }
  })
  const { auth, store, ctx } = await setup(fetchFn)
  await store.write(oldAccount)

  const restored = auth.restore()
  expect(auth.status().config).toBeNull()
  await restored
  expect(auth.status()).toMatchObject({
    config: { mode: 'account', user: { balance: 18 }, keys: [{ maskedKey: '••••1234' }] },
    defaultSelection: { provider: 'weilai-key-20', model: flash },
  })
  expect(received).toContain('/api/v1/model-plaza Bearer new-access')
  expect(await store.read()).toMatchObject({ accessToken: 'new-access', refreshToken: 'new-refresh' })
  expect(JSON.stringify(auth.status())).not.toMatch(/new-access|new-refresh|private-chat/)
  expect(await auth.signOut()).toMatchObject({ config: null, groups: [] })
  expect(ctx.llm.listProviders()).toEqual([])
  expect(await store.read()).toBeNull()
})

it('keeps the upstream TOTP challenge on the Host and consumes it once', async () => {
  const upstreamChallenge = 'private-challenge'
  const fetchFn = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: { requires_2fa: true, temp_token: upstreamChallenge } }))
    .mockResolvedValueOnce(Response.json({ data: { access_token: 'private-access', user: member } }))
    .mockResolvedValueOnce(Response.json({ data: [{ ...workingKey, group_id: group.id, group }] }))
    .mockResolvedValueOnce(Response.json({ data: { groups: [{ ...group, models: [{ id: flash }] }] } }))
  const { auth, store } = await setup(fetchFn)
  const challenge = await auth.signInAccount({ baseUrl, email: member.email, password: 'fixture' })
  expect(challenge).toMatchObject({ requires2FA: true })
  if (!('requires2FA' in challenge)) throw new Error('Expected a TOTP challenge')
  expect(challenge.tempToken).not.toBe(upstreamChallenge)
  expect(await store.read()).toBeNull()

  await expect(auth.signIn2FA({ tempToken: 'different-handle', totpCode: '012345' })).rejects.toMatchObject({ code: 'WEILAI_2FA_REQUIRED' })
  const credentials = { tempToken: challenge.tempToken, totpCode: '012345' }
  expect(await auth.signIn2FA(credentials)).toMatchObject({ config: { mode: 'account', user: member } })
  expect(fetchFn).toHaveBeenNthCalledWith(2, `${baseUrl}/api/v1/auth/login/2fa`, expect.objectContaining({
    body: '{"temp_token":"private-challenge","totp_code":"012345"}',
  }))
  await expect(auth.signIn2FA(credentials)).rejects.toMatchObject({ code: 'WEILAI_2FA_REQUIRED' })
})

it('sends a verification code to the selected installation without signing in', async () => {
  const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ message: 'Code sent' }))
  const { auth, store } = await setup(fetchFn)
  const result = await auth.sendVerifyCode({ baseUrl: ` ${baseUrl}/tenant/v1/ `, email: member.email })
  expect(result).toEqual({ message: 'Code sent', countdown: 60 })
  expect(fetchFn).toHaveBeenCalledWith(`${baseUrl}/tenant/api/v1/auth/send-verify-code`, expect.objectContaining({
    body: JSON.stringify({ email: member.email }),
  }))
  expect(auth.status().config).toBeNull()
  expect(await store.read()).toBeNull()
})

it('registers, creates an initial key, and publishes persisted credentials and the default route', async () => {
  const fetchFn = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: { access_token: 'new-access', refresh_token: 'new-refresh', user: member } }))
    .mockResolvedValueOnce(Response.json({ data: { items: [] } }))
    .mockResolvedValueOnce(Response.json({ data: { ...workingKey, group_id: group.id, group } }))
    .mockResolvedValueOnce(Response.json({ data: { groups: [{ ...group, models: [{ id: flash }] }] } }))
  const { auth, store, ctx } = await setup(fetchFn)
  const previousDefault = { provider: 'deepseek-official', model: 'deepseek-chat' }
  await ctx.plugin(DefaultModel, previousDefault)
  const saveSelection = vi.spyOn(ctx.agentDefaultModel, 'saveSelection')
  const status = await auth.registerAccount({
    baseUrl: `${baseUrl}/tenant/v1/`, email: member.email, password: 'fixture-password', verifyCode: '012345',
  })
  const defaultSelection = { provider: 'weilai-key-20', model: flash }
  expect(status).toMatchObject({
    config: { mode: 'account', baseUrl: `${baseUrl}/tenant`, user: member, keys: [{ maskedKey: '••••1234' }], defaultChatKeyId: 20 },
    defaultSelection,
  })
  expect(saveSelection).toHaveBeenCalledWith(defaultSelection)
  expect(ctx.llm.listProviders()).toEqual([{ id: defaultSelection.provider, name: group.name }])
  expect(await store.read()).toMatchObject({
    previousDefault, accessToken: 'new-access', refreshToken: 'new-refresh', keys: [{ key: workingKey.key }],
  })
  expect(fetchFn).toHaveBeenNthCalledWith(1, `${baseUrl}/tenant/api/v1/auth/register`, expect.objectContaining({
    method: 'POST', body: JSON.stringify({ email: member.email, password: 'fixture-password', verify_code: '012345' }),
  }))
  expect(fetchFn).toHaveBeenNthCalledWith(3, `${baseUrl}/tenant/api/v1/keys`, expect.objectContaining({
    method: 'POST', headers: { authorization: 'Bearer new-access', 'content-type': 'application/json' }, body: '{"name":"Default"}',
  }))
  expect(JSON.stringify(status)).not.toMatch(/new-access|new-refresh|private-chat/)
})

it('keeps the prior sign-in when a replacement key fails validation', async () => {
  const fetchFn = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: { groups: [] } }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: flash }] }))
    .mockResolvedValueOnce(Response.json({ data: { groups: [] } }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
  const { auth, store, ctx } = await setup(fetchFn)
  await auth.signInApiKey({ baseUrl, apiKey: 'first-key-1234' })
  await expect(auth.signInApiKey({ baseUrl, apiKey: 'invalid-key' })).rejects.toMatchObject({ status: 401 })
  expect(await store.read()).toMatchObject({ apiKey: 'first-key-1234' })
  expect(ctx.llm.listProviders()).toEqual([{ id: 'weilai-apikey', name: 'WeiLai.Chat' }])
  expect(auth.status().config).toEqual({ mode: 'api_key', baseUrl, maskedApiKey: '••••1234' })
})
