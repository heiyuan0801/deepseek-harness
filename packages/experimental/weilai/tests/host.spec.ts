import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import type { PeerScope } from '@deepseek-ai/dsh-client-connection'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import LlmRuntime, { ToolCallId } from '@deepseek-ai/dsh-llm'
import PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeTools from '@deepseek-ai/dsh-tool-registry-native'
import ToolsService from '@deepseek-ai/dsh-tools'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as Weilai from '../src/index.ts'

/** Socket-free WebServer for Loader tests that drive registered HTTP handlers in process. */
class InProcessWebServer extends WebServer {
  override [Service.init](): Promise<void> {
    return Promise.resolve()
  }
}

async function request(
  route: WebRoute, peer: PeerScope | undefined, method: string, path: string,
  input?: object, headers?: Record<string, string>,
) {
  const req = new IncomingMessage(new Socket())
  req.method = method
  req.url = path
  req.headers = { host: '127.0.0.1', 'content-type': 'application/json', ...headers }
  if (input !== undefined) req.push(Buffer.from(JSON.stringify(input)))
  req.push(null)
  req.complete = true
  const response = new ServerResponse(req)
  const end = vi.spyOn(response, 'end')
  try {
    await route.handler(req, response, peer)
    const data: unknown = end.mock.calls.at(-1)?.[0]
    return { status: response.statusCode, data }
  } finally {
    req.socket.destroy()
  }
}

it('loads the owner-only API, collaboration prompt, and image tools through Cordis configuration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'weilai-host-'))
  const ctx = new Context()
  const registered = vi.spyOn(WebServer.prototype, 'register')
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    await rm(directory, { recursive: true, force: true })
  })
  const fixture = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'black' } }).png().toBuffer()
  const outputDir = join(directory, 'data', 'weilai', 'images')
  const collabFile = join(directory, 'collaboration.json')
  const update = vi.fn<Context['settings']['update']>().mockResolvedValue(undefined)
  ctx.provide('settings', { update } satisfies Pick<Context['settings'], 'update'>)
  vi.stubEnv('DSH_HOME', directory)
  let plazaUnavailable = false
  let chatModel = 'deepseek-v4.1-flash'
  const batchBody = '{"model":"gpt-image-fixture","prompt":"A blue square","size":"1536x1024","n":2}'
  const upstream = vi.fn<typeof fetch>(async (input, init) => {
    switch (new URL(input instanceof Request ? input.url : input).pathname) {
      case '/api/v1/model-plaza': return plazaUnavailable ? new Response(null, { status: 503 }) : Response.json({ data: { groups: [
        { id: 3, name: 'Public group', platform: 'openai' },
        { id: 4, name: 'Advertised group', platform: 'openai' },
      ] } })
      case '/api/v1/auth/login': return Response.json({ data: { access_token: 'private-account-access', user: { id: 1, email: 'member@example.test' } } })
      case '/api/v1/auth/me': return Response.json({ data: { id: 1, email: 'member@example.test' } })
      case '/api/v1/settings/public':
        return Response.json({ data: { registration_enabled: true, email_verify_enabled: true, invitation_code_enabled: true } })
      case '/api/v1/auth/send-verify-code': return Response.json({ data: { message: 'Code sent', countdown: 45 } })
      case '/api/v1/auth/register':
        return Response.json({ data: { access_token: 'private-account-access', user: { id: 1, email: 'member@example.test' } } })
      case '/api/v1/keys': return Response.json({ data: [
        { id: 1, name: 'Chat', key: 'private-key-1111', status: 'active', group: { id: 3, name: 'Public group', platform: 'openai' } },
        { id: 2, name: 'Images', key: 'private-key-2222', status: 'active', group_id: 8, group_name: 'Custom images', platform: 'openai' },
      ] })
      case '/v1/models':
        return Response.json({ data: [{ id: new Headers(init?.headers).get('authorization') === 'Bearer private-image-5678' ? 'gpt-image-fixture' : chatModel }] })
      case '/v1/images/generations':
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer private-image-5678')
        return Response.json({
          data: Array.from({ length: init?.body === batchBody ? 2 : 1 }, () => ({ b64_json: fixture.toString('base64') })),
        })
      case '/v1/images/edits':
        expect(init?.body).toBeInstanceOf(FormData)
        if (!(init?.body instanceof FormData)) throw new TypeError('Expected multipart data')
        expect(init.body.get('n')).toBe('2')
        expect(init.body.get('size')).toBe('1024x1536')
        return Response.json({ data: [{ b64_json: fixture.toString('base64') }] })
      default: throw new Error('Unexpected upstream path')
    }
  })
  vi.stubGlobal('fetch', upstream)
  const config = join(directory, 'cordis.yml')
  const rows = [
    { name: 'cordis:llm' },
    { name: 'cordis:sessionData' },
    { name: 'cordis:projections' },
    { name: 'cordis:prompt' },
    { name: 'cordis:tools' },
    { name: 'cordis:native' },
    { name: 'cordis:webserver', config: { host: '127.0.0.1', port: 0 } },
    { name: 'cordis:connection' },
    { name: 'cordis:weilai', config: { collabFile } },
  ]
  await writeFile(config, rows.map(row => `- ${JSON.stringify(row)}\n`).join(''))
  ctx.baseUrl = pathToFileURL(directory).href + '/'
  await ctx.plugin(Loader)
  Object.assign(ctx.loader.builtins, {
    include: Include, llm: LlmRuntime, prompt: SystemPrompt, tools: ToolsService, native: NativeTools,
    webserver: InProcessWebServer, connection: Connection, weilai: Weilai,
    sessionData: PersistedSessionData, projections: SessionProjections,
  })
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
  await ctx.loader.await()
  const plugin = [...ctx.loader.entries()].find(entry => entry.options.name === 'cordis:weilai')
  const fiber = plugin?.fiber
  if (plugin === undefined || fiber === undefined) throw new Error('Expected the WeiLai Loader entry to mount')
  await fiber.await()
  const route = registered.mock.calls.map(([entry]) => entry).find(entry => entry.path === '/weilai/api')
  if (route === undefined || !('handler' in route)) throw new Error('Expected the WeiLai HTTP handler')
  expect(route.auth).toBe('required')
  const owner = ctx.connection.browserPeer
  ctx.connection.authentication.register({
    authenticate(req) {
      const headers = req.headers
      const header = headers instanceof Headers ? headers.get('authorization') : headers.authorization
      return header === 'Bearer fixture-owner' ? owner : undefined
    },
  })
  const headers = { authorization: 'Bearer fixture-owner' }
  expect(Weilai.Config({})).toEqual({ requestTimeoutMs: 180_000 })
  expect((await request(route, undefined, 'GET', '/weilai/api/status')).status).toBe(401)
  expect((await request(route, owner, 'GET', '/weilai/api/status', undefined, {
    ...headers, origin: 'https://other.example',
  })).status).toBe(403)
  const collabUrl = '/weilai/api/collab'
  for (const [method, path] of [['GET', collabUrl], ['POST', collabUrl], ['POST', `${collabUrl}/auto-assign`]] as const) {
    expect((await request(route, undefined, method, path)).status).toBe(401)
    expect((await request(route, owner, method, path, undefined, { ...headers, origin: 'https://other.example' })).status).toBe(403)
  }
  expect(JSON.parse(String((await request(route, owner, 'GET', collabUrl, undefined, headers)).data))).toMatchObject({
    config: { enabled: false, autoTeamMode: false }, availableRoutes: [],
  })
  const promptSection = async () => (await ctx.systemPrompt.assemble()).sections.find(section => section.name === 'weilai-multi-model-collab')
  expect((await promptSection())?.text).toBe('')
  const publicSettings = await request(
    route, owner, 'GET', '/weilai/api/public-settings?baseUrl=https%3A%2F%2Fregistration.example%2Fv1', undefined, headers,
  )
  expect(publicSettings.status).toBe(200)
  expect(JSON.parse(String(publicSettings.data))).toMatchObject({
    registrationEnabled: true, emailVerifyEnabled: true, promoCodeEnabled: false, invitationCodeEnabled: true,
  })
  expect(upstream).toHaveBeenLastCalledWith('https://registration.example/api/v1/settings/public', expect.anything())
  const registration = { baseUrl: 'https://registration.example/v1', email: 'member@example.test' }
  expect((await request(route, undefined, 'POST', '/weilai/api/register/send-code', registration)).status).toBe(401)
  expect((await request(route, owner, 'POST', '/weilai/api/register/send-code', { ...registration, email: 'invalid' }, headers)).status).toBe(400)
  const code = await request(route, owner, 'POST', '/weilai/api/register/send-code', registration, headers)
  expect(code).toEqual({ status: 200, data: '{"message":"Code sent","countdown":45}' })
  expect(upstream).toHaveBeenLastCalledWith('https://registration.example/api/v1/auth/send-verify-code', expect.objectContaining({
    body: '{"email":"member@example.test"}',
  }))
  const registeredAccount = await request(route, owner, 'POST', '/weilai/api/register', {
    ...registration, password: 'private-password', verifyCode: '012345', invitationCode: 'invitation-fixture',
  }, headers)
  expect(registeredAccount.status).toBe(200)
  expect(JSON.parse(String(registeredAccount.data))).toMatchObject({
    config: { mode: 'account', baseUrl: 'https://registration.example', user: { email: registration.email } },
  })
  expect(registeredAccount.data).not.toContain('private-account-access')
  expect(upstream).toHaveBeenCalledWith('https://registration.example/api/v1/auth/register', expect.objectContaining({
    body: '{"email":"member@example.test","password":"private-password","verify_code":"012345","invitation_code":"invitation-fixture"}',
  }))
  const signIn = await request(route, owner, 'POST', '/weilai/api/login/apikey', {
    baseUrl: 'https://gateway.example', apiKey: 'direct-private-1234', imageApiKey: 'private-image-5678', defaultImageModel: 'gpt-image-fixture',
  }, headers)
  expect(signIn.status).toBe(200)
  expect(signIn.data).toContain('••••1234')
  expect(signIn.data).not.toContain('direct-private')
  expect(signIn.data).toContain('"maskedImageApiKey":"••••5678"')
  expect(signIn.data).toContain('"defaultImageModel":"gpt-image-fixture"')
  expect(signIn.data).not.toContain('private-image')

  const researcher = { id: 'researcher', name: '快速探索与调研', description: 'Explore the codebase.', enabled: true }
  const collabConfig = { enabled: true, autoTeamMode: true, roles: [researcher] }
  expect((await request(route, owner, 'POST', collabUrl, { ...collabConfig, roles: [researcher, researcher] }, headers)).status).toBe(400)
  expect(update).not.toHaveBeenCalled()
  const changed = vi.fn()
  ctx.on('system-prompt/change', changed)
  const collaboration = await request(route, owner, 'POST', collabUrl, collabConfig, headers)
  expect(collaboration.status).toBe(200)
  expect(JSON.parse(String(collaboration.data))).toEqual({
    config: collabConfig, availableRoutes: [{ provider: 'weilai-apikey', displayName: 'WeiLai.Chat', models: [chatModel] }],
  })
  expect(collaboration.data).not.toContain('direct-private')
  expect(update).toHaveBeenLastCalledWith('subagent-model-selection-settings', {
    enabled: true, allowedModels: [{ provider: 'weilai-apikey', model: chatModel }],
  })
  expect(changed).toHaveBeenCalledOnce()
  expect((await promptSection())?.order).toBe(350)
  expect((await promptSection())?.text).toContain('(inherit current model)')
  const assigned = await request(route, owner, 'POST', `${collabUrl}/auto-assign`, undefined, headers)
  expect(assigned.status).toBe(200)
  expect(JSON.parse(String(assigned.data))).toMatchObject({
    config: { roles: [{ ...researcher, provider: 'weilai-apikey', model: chatModel }] },
  })
  expect((await promptSection())?.text).toContain('"model":"deepseek-v4.1-flash"')
  expect(JSON.parse(await readFile(collabFile, 'utf8'))).toEqual({
    ...collabConfig, roles: [{ ...researcher, provider: 'weilai-apikey', model: chatModel }],
  })
  chatModel = 'deepseek-v4-flash'
  expect((await request(route, owner, 'POST', '/weilai/api/refresh', undefined, headers)).status).toBe(200)
  expect(update).toHaveBeenLastCalledWith('subagent-model-selection-settings', {
    enabled: true, allowedModels: [
      { provider: 'weilai-apikey', model: 'deepseek-v4-flash' },
      { provider: 'weilai-apikey', model: 'deepseek-v4.1-flash' },
    ],
  })
  expect((await promptSection())?.text).toContain('(inherit current model)')
  expect((await request(route, owner, 'POST', collabUrl, { ...collabConfig, enabled: false }, headers)).status).toBe(200)
  expect(update).toHaveBeenLastCalledWith('subagent-model-selection-settings', { enabled: false })
  expect((await promptSection())?.text).toBe('')

  const imageModels = await request(route, owner, 'GET', '/weilai/api/image/models', undefined, headers)
  expect(imageModels.data).toBe('{"models":["gpt-image-fixture"]}')
  const imagePreference = await request(route, owner, 'POST', '/weilai/api/keys/select', { defaultImageModel: 'dall-e-3' }, headers)
  expect(imagePreference.data).toContain('"defaultImageModel":"dall-e-3"')
  expect(ctx.llm.listProviders()).toEqual([{ id: 'weilai-apikey', name: 'WeiLai.Chat' }])
  expect(ctx.tools.getAll().map(tool => tool.name)).toEqual(['weilai_generate_image', 'weilai_edit_image'])
  const outcome = await ctx.tools.execute({
    calls: [{
      type: 'tool-call', id: ToolCallId('test-call'), name: 'weilai_generate_image',
      arguments: JSON.stringify({ model: 'gpt-image-2.5-flare', prompt: 'A black square' }),
    }],
    signal: new AbortController().signal,
  })
  const output = outcome.results[0]?.result.content[0]
  expect(output).toMatchObject({ type: 'text' })
  if (output?.type !== 'text') throw new Error('Expected a saved image path')
  const image = basename(output.text.replace('Saved image to ', ''))
  expect(output.text.replace(join(outputDir, image), '<image.png>')).toMatchInlineSnapshot('"Saved image to <image.png>"')
  const preview = `/weilai/api/images/${image}`
  expect((await request(route, undefined, 'GET', preview)).status).toBe(401)
  const loadedImage = await request(route, owner, 'GET', preview, undefined, headers)
  expect(loadedImage.status).toBe(200)
  expect(loadedImage.data).toEqual(fixture)
  const historyUrl = '/weilai/api/image/history'
  expect((await request(route, undefined, 'GET', historyUrl)).status).toBe(401)
  expect((await request(route, undefined, 'DELETE', `${historyUrl}/${image}`)).status).toBe(401)
  const history = await request(route, owner, 'GET', historyUrl, undefined, headers)
  expect(history.status).toBe(200)
  expect(JSON.parse(String(history.data))).toMatchObject({ items: [{ filename: image, mode: 'generate', previewUrl: preview }] })
  expect((await request(route, owner, 'DELETE', `${historyUrl}/%2E%2E%2F${image}`, undefined, headers)).status).toBe(404)
  expect(await request(route, owner, 'DELETE', `${historyUrl}/${image}`, undefined, headers)).toEqual({
    status: 200, data: '{"deleted":true}',
  })
  expect((await request(route, owner, 'GET', preview, undefined, headers)).status).toBe(404)
  expect(await request(route, owner, 'GET', historyUrl, undefined, headers)).toEqual({ status: 200, data: '{"items":[]}' })
  const imageParams = { model: 'gpt-image-fixture', prompt: 'A blue square' }
  const generationUrl = '/weilai/api/image/generate'
  const editUrl = '/weilai/api/image/edit'
  const editParams = { ...imageParams, image: `data:image/png;base64,${fixture.toString('base64')}` }
  expect((await request(route, owner, 'POST', generationUrl, { ...imageParams, n: 5 }, headers)).status).toBe(400)
  expect((await request(route, owner, 'POST', editUrl, { ...editParams, n: 1.5 }, headers)).status).toBe(400)
  const batch = await request(route, owner, 'POST', generationUrl, { ...imageParams, aspectRatio: '16:9', n: 2 }, headers)
  expect(batch.status).toBe(200)
  const filenameMatcher: unknown = expect.any(String)
  expect(JSON.parse(String(batch.data))).toMatchObject({
    filename: filenameMatcher, items: [{ filename: filenameMatcher }, { filename: filenameMatcher }],
  })
  expect(upstream).toHaveBeenLastCalledWith('https://gateway.example/v1/images/generations', expect.objectContaining({ body: batchBody }))
  const edited = await request(route, owner, 'POST', editUrl, { ...editParams, aspectRatio: '2:3', n: 2 }, headers)
  expect(edited.status).toBe(200)
  const allImages = await request(route, owner, 'GET', historyUrl, undefined, headers)
  expect(JSON.parse(String(allImages.data))).toMatchObject({
    items: [
      { mode: 'edit', size: '1024x1536', aspectRatio: '2:3' },
      { mode: 'generate', size: '1536x1024', aspectRatio: '16:9' },
      { mode: 'generate', size: '1536x1024', aspectRatio: '16:9' },
    ],
  })
  const signOut = await request(route, owner, 'POST', '/weilai/api/logout', undefined, headers)
  expect(signOut.status).toBe(200)
  expect(ctx.llm.listProviders()).toHaveLength(0)
  expect(JSON.parse(String((await request(route, owner, 'GET', collabUrl, undefined, headers)).data))).toMatchObject({ availableRoutes: [] })
  const accountLogin = await request(route, owner, 'POST', '/weilai/api/login/account', {
    baseUrl: 'https://gateway.example', email: 'member@example.test', password: 'private-password',
  }, headers)
  expect(accountLogin.status).toBe(200)
  const beforeStatus = upstream.mock.calls.length
  expect((await request(route, owner, 'GET', '/weilai/api/status', undefined, headers)).status).toBe(200)
  expect(upstream.mock.calls).toHaveLength(beforeStatus)
  const keys = await request(route, owner, 'GET', '/weilai/api/keys', undefined, headers)
  expect(keys.data).toContain('"groups":[{"id":3,"name":"Public group","platform":"openai"},{"id":4,"name":"Advertised group","platform":"openai"},{"id":8,"name":"Custom images","platform":"openai"}]')
  expect(keys.data).not.toContain('private-key')
  plazaUnavailable = true
  const fallback = await request(route, owner, 'GET', '/weilai/api/keys', undefined, headers)
  expect(fallback.status).toBe(200)
  expect(fallback.data).toContain('"groups":[{"id":3,"name":"Public group","platform":"openai"},{"id":8,"name":"Custom images","platform":"openai"}]')
  expect((await request(route, owner, 'POST', collabUrl, collabConfig, headers)).status).toBe(200)
  expect(await promptSection()).toBeDefined()
  await plugin.update({ disabled: true })
  expect(ctx.tools.getAll()).toEqual([])
  expect(await promptSection()).toBeUndefined()
  const releaseProbe = ctx.webServer.register(route)
  releaseProbe()

  // Re-enable the same Loader entry with the saved auth and collaboration files.
  plazaUnavailable = false
  const selectionWrites = update.mock.calls.length
  await plugin.update({ disabled: false })
  const restarted = registered.mock.calls.at(-1)?.[0]
  if (restarted === undefined || restarted === route || !('handler' in restarted)) {
    throw new Error('Expected a new WeiLai route after restart')
  }
  await expect.poll(async (): Promise<unknown> => {
    const response = await request(restarted, owner, 'GET', collabUrl, undefined, headers)
    const value: unknown = JSON.parse(String(response.data))
    return value
  }).toMatchObject({
    config: collabConfig, availableRoutes: [{ provider: 'weilai-key-1', models: [chatModel] }],
  })
  expect(update).toHaveBeenCalledTimes(selectionWrites + 1)
  expect(update).toHaveBeenLastCalledWith('subagent-model-selection-settings', {
    enabled: true, allowedModels: [{ provider: 'weilai-key-1', model: chatModel }],
  })
  expect((await promptSection())?.text).toContain('Explore the codebase.')
})
