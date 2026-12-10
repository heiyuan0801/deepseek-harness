import { expect, it, vi } from 'vitest'
import { createWeilaiClientApi } from '../src/client/api.ts'
import { WeilaiClientStore } from '../src/client/store.ts'

const signedOut = { config: null, groups: [] }
const direct = { config: { mode: 'api_key', baseUrl: 'https://gateway.example', maskedApiKey: '••••1234', defaultImageModel: 'fixture-image' }, groups: [] }
const accountKey = { id: 9, name: 'Work', maskedKey: '••••1234', status: 'active', groupId: 5 }
const account = { config: { mode: 'account', baseUrl: 'https://gateway.example', user: { id: 4, email: 'member@example.test', balance: 12 }, keys: [accountKey] }, groups: [] }
const directory = { keys: [accountKey], groups: [{ id: 5, name: 'Internal', platform: 'openai' }] }

function setup(handler: typeof fetch) {
  const lifetime = new AbortController()
  const fetchFn = vi.fn(handler)
  const api = createWeilaiClientApi('https://host.example/workspace/', fetchFn, lifetime.signal)
  return { api, store: new WeilaiClientStore(api, lifetime.signal), fetchFn, lifetime }
}

function getPath(input: Parameters<typeof fetch>[0]): string {
  return new URL(input instanceof Request ? input.url : input).pathname
}

it('uses the authenticated Host origin, cookie credentials, and JSON bodies', async () => {
  const { store, fetchFn, lifetime } = setup(async () => Response.json(direct))
  await store.loginApiKey({ apiKey: 'private-chat', imageApiKey: 'private-image', defaultImageModel: 'fixture-image' })
  expect(fetchFn).toHaveBeenCalledWith(new URL('https://host.example/weilai/api/login/apikey'), {
    method: 'POST', credentials: 'same-origin', signal: lifetime.signal, redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ apiKey: 'private-chat', imageApiKey: 'private-image', defaultImageModel: 'fixture-image' }),
  })
  expect(store.getSnapshot().status).toEqual(direct)
  expect(JSON.stringify(store.getSnapshot())).not.toContain('private-')
})

it('keeps login open for the 2FA challenge and loads keys after verification', async () => {
  const { store } = setup(async (input) => {
    const path = getPath(input)
    switch (path) {
      case '/weilai/api/public-settings':
        return Response.json({ siteName: 'WeiLai.Chat', totpEnabled: true, customEndpoints: [], customMenuItems: [] })
      case '/weilai/api/login/account': return Response.json({ requires2FA: true, tempToken: 'opaque-handle' })
      case '/weilai/api/login/2fa': return Response.json(account)
      case '/weilai/api/keys': return Response.json(directory)
      case '/weilai/api/logout': return Response.json(signedOut)
      default: throw new Error(path)
    }
  })
  const subscriber = vi.fn()
  const unsubscribe = store.subscribe(subscriber)
  store.openLogin()
  const result = await store.loginAccount({ baseUrl: 'https://gateway.example', email: 'member@example.test', password: 'private' })
  expect(result).toEqual({ requires2FA: true, tempToken: 'opaque-handle' })
  expect(store.getSnapshot().loginOpen).toBe(true)
  expect(store.getSnapshot().status).toBeUndefined()
  expect(JSON.stringify(store.getSnapshot())).not.toContain('opaque-handle')
  await store.verify2FA({ tempToken: 'opaque-handle', totpCode: '123456' })
  await store.loadKeys()
  expect(store.getSnapshot()).toMatchObject({ status: account, ...directory, loginOpen: false })
  expect(subscriber).toHaveBeenCalled()
  unsubscribe()
  subscriber.mockClear()
  await store.logout()
  expect(store.getSnapshot()).toMatchObject({ status: signedOut, groups: [], keys: [] })
  expect(subscriber).not.toHaveBeenCalled()
})

it('discards an old status response after a successful login', async () => {
  const pending = Promise.withResolvers<Response>()
  const { store } = setup(async input => getPath(input).endsWith('/status') ? pending.promise : Response.json(direct))
  const refresh = store.refreshStatus()
  expect(store.getSnapshot().loading.status).toBe(true)
  await store.loginApiKey({ apiKey: 'private-chat' })
  pending.resolve(Response.json(signedOut))
  await refresh
  expect(store.getSnapshot()).toMatchObject({ status: direct, loading: { status: false } })
})

it('does not restore old keys when an in-flight directory finishes after logout', async () => {
  const pending = Promise.withResolvers<Response>()
  const { store } = setup(async (input) => {
    const path = getPath(input)
    return path.endsWith('/keys') ? pending.promise : Response.json(path.endsWith('/status') ? account : signedOut)
  })
  await store.refreshStatus()
  const load = store.loadKeys()
  await store.logout()
  pending.resolve(Response.json(directory))
  await load
  expect(store.getSnapshot()).toMatchObject({ status: signedOut, groups: [], keys: [] })
})

it('contains permission failures and rejects non-Host image previews', async () => {
  const { store, api } = setup(async input => getPath(input).endsWith('/status')
    ? new Response('unauthorized', { status: 401 })
    : Response.json({ previewUrl: 'https://unexpected.example/picture.png', filename: 'a1111111-1111-1111-1111-111111111111.png', filePath: '/tmp/example' }))
  await store.refreshStatus()
  expect(store.getSnapshot()).toMatchObject({ status: undefined, error: { status: 'ownerRequired' } })
  await store.generateImage({ model: 'example', prompt: 'A blue circle' })
  expect(store.getSnapshot()).toMatchObject({ gallery: [], error: { image: 'imageFailed' } })
  await expect(api.readImage('https://unexpected.example/weilai/api/images/example.png')).rejects.toMatchObject({ code: 'WEILAI_RESPONSE' })
})

it('loads, saves, and auto-assigns multi-model collaboration config', async () => {
  const initial = {
    config: {
      enabled: false, autoTeamMode: true,
      roles: [{ id: 'frontend', name: 'Frontend', description: 'UI work', enabled: true }],
    },
    availableRoutes: [{ provider: 'weilai-key-1', displayName: 'Gemini Group', models: ['gemini-2.5-pro'] }],
  }
  const assigned = {
    ...initial,
    config: {
      ...initial.config,
      enabled: true,
      roles: [{
        id: 'frontend', name: 'Frontend', description: 'UI work', enabled: true,
        provider: 'weilai-key-1', model: 'gemini-2.5-pro',
      }],
    },
  }
  const { store } = setup(async (input, init) => {
    const path = getPath(input)
    if (path === '/weilai/api/collab' && init?.method === 'POST') return Response.json(assigned)
    if (path === '/weilai/api/collab') return Response.json(initial)
    if (path === '/weilai/api/collab/auto-assign' && init?.method === 'POST') return Response.json(assigned)
    throw new Error(`${init?.method ?? 'GET'} ${path}`)
  })
  store.openCollab()
  expect(store.getSnapshot().collabOpen).toBe(true)
  await vi.waitFor(() => { expect(store.getSnapshot().collab).toEqual(initial) })
  await store.autoAssignCollab()
  expect(store.getSnapshot().collab).toEqual(assigned)
  await store.saveCollab(assigned.config)
  expect(store.getSnapshot().collab?.config.enabled).toBe(true)
  store.closeCollab()
  expect(store.getSnapshot().collabOpen).toBe(false)
})
