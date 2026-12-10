import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandNumber } from '@deepseek-ai/dsh-brand'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { discoverWeilaiRoutes, WeilaiLlmRouteManager } from '../src/llm-routes.ts'
import type { WeilaiAccountConfig, WeilaiGroupId, WeilaiKeyId, WeilaiSecretKey, WeilaiUserId } from '../src/types.ts'

const site = 'https://gateway.example'
const flash = 'deepseek-v4.1-flash'
const opus = 'claude-opus-4-6'
const glm = 'glm-5.3'
const keyId = (id: number) => brandNumber<WeilaiKeyId>(id)

function chatKey(id: number, group: { id: number; name: string; platform: string }, secret: string): WeilaiSecretKey {
  return {
    id: keyId(id), groupId: brandNumber<WeilaiGroupId>(group.id), name: `Key ${id}`,
    groupName: group.name, platform: group.platform, key: secret, status: 'active',
  }
}

const deepseek = { id: 1, name: 'DEEPSEEK自部署', platform: 'deepseek', models: [{ name: flash }] }
const lowCost = { id: 2, name: 'DEEPSEEK低价', platform: 'deepseek', models: [{ name: flash }] }
const anthropic = { id: 3, name: 'Claude Direct', platform: 'anthropic', models: [{ name: 'claude-sonnet-4-5' }] }
const image = { id: 4, name: '生图专用', platform: 'openai', models: [{ name: 'gpt-image-2.5-flare' }] }
const noModels = { id: 5, name: 'GLM 管key', platform: 'openai', models: [] }
const groups = [deepseek, lowCost, anthropic, image, noModels]
const account: WeilaiAccountConfig = {
  mode: 'account', baseUrl: site, accessToken: 'owner-jwt',
  user: { id: brandNumber<WeilaiUserId>(1), email: 'owner@example.test' },
  keys: [
    chatKey(1, deepseek, 'first-key'), chatKey(2, deepseek, 'preferred-key'), chatKey(3, lowCost, 'low-cost-key'),
    chatKey(4, anthropic, 'anthropic-key'), chatKey(5, image, 'image-key'), chatKey(6, noModels, 'glm-key'),
  ],
  defaultChatKeyId: keyId(2),
}

function catalogFetch() {
  return vi.fn<typeof fetch>(async (input, init) => {
    if (input === `${site}/api/v1/model-plaza`) return Response.json({ code: 0, data: { groups } })
    if (input !== `${site}/v1/models`) throw new Error('Unexpected request URL')
    const authorization = new Headers(init?.headers).get('authorization')
    if (authorization === 'Bearer anthropic-key') return Response.json({ data: [{ id: opus }] })
    if (authorization === 'Bearer glm-key') return Response.json({ data: [{ id: glm }] })
    if (authorization === 'Bearer direct-key') return Response.json({
      data: [{ id: flash }, { id: 'gpt-image-2.5-flare' }, { id: 'gpt-5.6' }, { id: flash }],
    })
    throw new Error('Unexpected listing credential')
  })
}

afterEach(() => vi.unstubAllGlobals())

describe('WeiLai group routes', () => {
  it('uses the preferred duplicate, exact group models, and per-key discovery for Anthropic and empty groups', async () => {
    const fetchFn = catalogFetch()
    const catalog = await discoverWeilaiRoutes(account, fetchFn)
    expect(catalog.routes.map(route => [route.provider, route.displayName, route.apiKey, route.models])).toEqual([
      ['weilai-key-2', deepseek.name, 'preferred-key', [flash]],
      ['weilai-key-3', lowCost.name, 'low-cost-key', [flash]],
      ['weilai-key-4', anthropic.name, 'anthropic-key', [opus]],
      ['weilai-key-6', noModels.name, 'glm-key', [glm]],
    ])
    expect(catalog.profiles.get('weilai-key-2')).toMatchObject({ api: 'openai-completions', baseURL: `${site}/v1` })
    expect(catalog.profiles.get('weilai-key-4')).toMatchObject({ api: 'anthropic-messages', baseURL: site })
    expect(fetchFn.mock.calls.map(call => new Headers(call[1]?.headers).get('authorization'))).toEqual([
      'Bearer owner-jwt', 'Bearer anthropic-key', 'Bearer glm-key',
    ])
  })

  it('offers only directly listed chat models in API key mode', async () => {
    const catalog = await discoverWeilaiRoutes({ mode: 'api_key', baseUrl: site, apiKey: 'direct-key' }, catalogFetch())
    expect(catalog.routes).toMatchObject([{ provider: 'weilai-apikey', displayName: 'WeiLai.Chat', models: [flash, 'gpt-5.6'] }])
    expect(catalog.profiles.get('weilai-apikey')).toMatchObject({ api: 'openai-completions', baseURL: `${site}/v1` })
  })

  it('keeps running with a key-scoped listing when the plaza is unavailable to anonymous callers', async () => {
    const fetchFn = catalogFetch().mockResolvedValueOnce(new Response(null, { status: 403 }))
    const catalog = await discoverWeilaiRoutes({ mode: 'api_key', baseUrl: site, apiKey: 'direct-key' }, fetchFn)
    expect(catalog.routes[0]?.models).toEqual([flash, 'gpt-5.6'])
  })

  it('uses family windows in prepared LLM calls and prefers the key catalog over plaza metadata', async () => {
    const expected = [
      [flash, 1_000_000], ['deepseek-v3', 128_000], ['deepseek-chat', 128_000], [opus, 200_000],
      [glm, 200_000], ['kimi-k3', 262_144], ['minimax-m4', 204_800], ['gpt-5', 400_000],
      ['gpt-6', 1_000_000], ['gemini-2.5-flash', 1_048_576], ['gemini-3.1-pro', 1_048_576], ['grok-4', 256_000],
      ['claude-custom', 300_000], ['gpt-4o-custom', 96_000],
    ] as const
    const fetchFn = catalogFetch()
      .mockResolvedValueOnce(Response.json({ data: { groups: [
        { ...anthropic, models: [{ id: 'claude-custom', context_window: 300_000 }, { id: 'gpt-4o-custom', context_window: 192_000 }] },
      ] } }))
      .mockResolvedValueOnce(Response.json({ data: expected.map(([id]) =>
        id === 'gpt-4o-custom' ? { id, context_length: 96_000 } : { id }) }))
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const manager = new WeilaiLlmRouteManager(ctx)
    try {
      manager.replace(await discoverWeilaiRoutes({ mode: 'api_key', baseUrl: site, apiKey: 'direct-key' }, fetchFn))
      for (const [model, contextWindow] of expected) {
        expect(await ctx.llm.prepareCall({ provider: 'weilai-apikey', model })).toMatchObject({ context: { contextWindow } })
      }
    } finally {
      manager.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('keeps mixed Anthropic and OpenAI models on one group route', async () => {
    const fetchFn = catalogFetch()
      .mockResolvedValueOnce(Response.json({ data: { groups } }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: opus }, { id: flash }] }))
    const catalog = await discoverWeilaiRoutes({ ...account, keys: [chatKey(4, anthropic, 'anthropic-key')] }, fetchFn)
    expect(catalog.routes).toMatchObject([{ models: [opus, flash], provider: 'weilai-key-4' }])
    const models = catalog.profiles.get('weilai-key-4')?.piProvider?.getModels()
    expect(models).toMatchObject([
      { id: opus, baseUrl: site, api: 'anthropic-messages' },
      { id: flash, baseUrl: `${site}/v1`, api: 'openai-completions' },
    ])
  })

  it('dispatches raw model ids with the exact route key, then removes all registrations', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const manager = new WeilaiLlmRouteManager(ctx)
    const changes = vi.fn()
    ctx.on('llm/adapters-updated', changes)
    try {
      const catalog = await discoverWeilaiRoutes(account, catalogFetch())
      manager.replace(catalog)
      expect(manager.getDefaultSelection()).toEqual({ provider: 'weilai-key-2', model: flash })
      expect(await ctx.llm.listModels('weilai-key-2')).toMatchObject([{ id: flash, inputModalities: ['text'] }])
      expect(await ctx.llm.prepareCall({ provider: 'weilai-key-2', model: flash })).toMatchObject({
        context: { contextWindow: 1_000_000 }, config: { maxTokens: 65_536 },
      })
      const requests: Array<{ url: string; key: string | null; body: unknown }> = []
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init)
        const body: unknown = await request.json()
        requests.push({ url: request.url, key: request.headers.get('authorization') ?? request.headers.get('x-api-key'), body })
        return Response.json({ error: { message: 'End fixture stream' } }, { status: 400 })
      })
      for (const [provider, model] of [['weilai-key-2', flash], ['weilai-key-3', flash], ['weilai-key-4', opus]] as const) {
        try {
          for await (const chunk of ctx.llm.stream({ provider, model, messages: [] })) {
            expect(chunk).toBeDefined()
          }
        } catch (error) {
          expect(error).toBeInstanceOf(Error)
        }
      }
      expect(requests).toMatchObject([
        { url: `${site}/v1/chat/completions`, key: 'Bearer preferred-key', body: { model: flash } },
        { url: `${site}/v1/chat/completions`, key: 'Bearer low-cost-key', body: { model: flash } },
        { url: `${site}/v1/messages?beta=true`, key: 'anthropic-key', body: { model: opus } },
      ])
      expect(JSON.stringify(manager.getGroups())).not.toContain('preferred-key')
      manager.replace(undefined)
      expect(ctx.llm.listProviders()).toEqual([])
      expect(changes).toHaveBeenCalledTimes(2)
      manager.replace(catalog)
      expect(ctx.llm.listProviders()).toHaveLength(4)
      manager.dispose()
      expect(ctx.llm.listProviders()).toEqual([])
    } finally {
      manager.dispose()
      await ctx.fiber.dispose()
    }
  })
})
