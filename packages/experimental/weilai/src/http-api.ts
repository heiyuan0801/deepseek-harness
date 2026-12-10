/** Owner-only HTTP routes for WeiLai registration, sign-in, keys, collaboration, and image history. */
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { brandNumber } from '@deepseek-ai/dsh-brand'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { z } from 'zod'
import type { WeilaiAuth } from './auth.ts'
import { weilaiCollabConfigSchema, type WeilaiCollabManager } from './collab.ts'
import { weilaiRemoteUpdateSchema, type WeilaiRemoteManager } from './remote.ts'
import { toPublicWeilaiKey } from './store.ts'
import { WeilaiError } from './errors.ts'
import {
  deleteWeilaiImageHistoryEntry, editWeilaiImage, generateWeilaiImage, listWeilaiImageHistory, resolveWeilaiImageKey,
  WEILAI_IMAGE_FILENAME, WEILAI_IMAGE_MAX_BYTES,
} from './image-service.ts'
import { fetchWeilaiGatewayModels, fetchWeilaiModelPlaza, fetchWeilaiPublicSettings, isWeilaiImageModelId } from './sub2api.ts'
import { normalizeWeilaiBaseUrl, WEILAI_API_PREFIX, WEILAI_DEFAULT_IMAGE_MODELS } from './types.ts'
import type { WeilaiGroupId, WeilaiKeyDirectory, WeilaiKeyId } from './types.ts'

const nonBlank = z.string().trim().min(1)
const baseUrl = z.string().optional()
const id = z.number().int().positive()
const accountLogin = z.object({ baseUrl, email: nonBlank, password: z.string().min(1) })
const sendCode = z.object({ baseUrl, email: nonBlank.pipe(z.email()) })
const optionalCode = z.string().trim().optional()
const registerAccount = sendCode.extend({
  password: z.string().min(1), verifyCode: optionalCode, promoCode: optionalCode, invitationCode: optionalCode,
})
const apiKeyLogin = z.object({ baseUrl, apiKey: nonBlank, imageApiKey: nonBlank.optional(), defaultImageModel: nonBlank.optional() })
const secondFactor = z.object({ tempToken: nonBlank, totpCode: z.string().regex(/^\d{6}$/) })
const createKey = z.object({
  name: nonBlank, groupId: id.transform(value => brandNumber<WeilaiGroupId>(value)).nullish().transform(value => value ?? undefined),
})
const keyPreference = id.transform(value => brandNumber<WeilaiKeyId>(value)).nullable().optional()
const selectKeys = z.object({ chatKeyId: keyPreference, imageKeyId: keyPreference, defaultImageModel: nonBlank.nullish() })
const generate = z.object({
  model: nonBlank, prompt: nonBlank, size: nonBlank.optional(), quality: nonBlank.optional(),
  n: z.number().int().min(1).max(4).optional(), aspectRatio: nonBlank.optional(),
})
const edit = generate.extend({ image: nonBlank, mask: nonBlank.optional() })
const pngPath = /^\/images\/([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\.png)$/
const historyEntryPrefix = '/image/history/'
const remoteDevicePrefix = '/remote/devices/'
const jsonBodyLimit = 1024 * 1024
const imageBodyLimit = 2 * Math.ceil(WEILAI_IMAGE_MAX_BYTES / 3) * 4 + jsonBodyLimit

function isOwner(principal: { readonly kind: string }): boolean {
  return principal.kind === 'owner'
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function body<T>(req: IncomingMessage, schema: z.ZodType<T>, limit = jsonBodyLimit): Promise<T> {
  if (req.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
    throw new WeilaiError('Send WeiLai requests as application/json.', 'WEILAI_CONTENT_TYPE', 415)
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) throw new WeilaiError('Invalid request body.', 'WEILAI_INVALID_INPUT', 400)
    size += chunk.length
    if (size > limit) {
      req.resume()
      throw new WeilaiError('The request exceeds the body size limit.', 'WEILAI_BODY_TOO_LARGE', 413)
    }
    chunks.push(chunk)
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
    return schema.parse(value)
  } catch (cause) {
    throw new WeilaiError('Check the WeiLai request fields and try again.', 'WEILAI_INVALID_INPUT', 400, { cause })
  }
}

async function preview(outputDir: string, filename: string, res: ServerResponse): Promise<void> {
  try {
    const file = await open(join(outputDir, filename), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size > WEILAI_IMAGE_MAX_BYTES) {
        throw new WeilaiError('The requested image is unavailable.', 'WEILAI_IMAGE_NOT_FOUND', 404)
      }
      const bytes = await file.readFile()
      res.writeHead(200, {
        'content-type': 'image/png', 'content-length': bytes.length, 'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      })
      res.end(bytes)
    } finally {
      await file.close()
    }
  } catch (cause) {
    if (cause instanceof WeilaiError) throw cause
    if (typeof cause === 'object' && cause !== null && 'code' in cause && ['ENOENT', 'ELOOP'].includes(String(cause.code))) {
      throw new WeilaiError('The requested image is unavailable.', 'WEILAI_IMAGE_NOT_FOUND', 404, { cause })
    }
    throw new WeilaiError('Could not open the requested image.', 'WEILAI_IMAGE_READ', 500, { cause })
  }
}

async function imageModels(auth: WeilaiAuth, fetchFn: typeof fetch): Promise<{ models: readonly string[] }> {
  const config = auth.getConfig()
  if (config === null) return { models: WEILAI_DEFAULT_IMAGE_MODELS }
  const models = await fetchWeilaiGatewayModels(config.baseUrl, resolveWeilaiImageKey(config), fetchFn)
  const ids = [...new Set(models.map(model => model.id).filter(isWeilaiImageModelId))]
  return { models: ids.length > 0 ? ids : WEILAI_DEFAULT_IMAGE_MODELS }
}

async function keyDirectory(auth: WeilaiAuth, fetchFn: typeof fetch): Promise<WeilaiKeyDirectory> {
  const config = auth.getConfig()
  if (config?.mode !== 'account') return { keys: [], groups: [] }
  const catalog = await fetchWeilaiModelPlaza(config.baseUrl, fetchFn, config.accessToken).catch(() => [])
  const groups = new Map(catalog.map(({ id, name, platform }) => [id, { id, name, platform }]))
  for (const key of config.keys) {
    const id = key.group?.id ?? key.groupId
    const name = key.group?.name ?? key.groupName
    if (id !== undefined && name !== undefined && !groups.has(id)) {
      groups.set(id, { id, name, platform: key.group?.platform ?? key.platform ?? '' })
    }
  }
  return { keys: config.keys.map(toPublicWeilaiKey), groups: [...groups.values()] }
}

/**
 * Mount the WeiLai API and verify owner admission before reading any input.
 * @param ctx - plugin context with WebServer and Connection.
 * @param auth - Host sign-in owner.
 * @param collab - Host collaboration preferences and route synchronization.
 * @param remote - Host remote access bridge and relay tunnel manager.
 * @param outputDir - directory containing generated previews.
 * @param fetchFn - lifecycle-bound Fetch implementation.
 * @param signal - aborts HTTP input when the plugin unloads.
 */
export function registerWeilaiHttpApi(
  ctx: Context,
  auth: WeilaiAuth,
  collab: WeilaiCollabManager,
  remote: WeilaiRemoteManager,
  outputDir: string,
  fetchFn: typeof fetch,
  signal: AbortSignal,
): void {
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: WEILAI_API_PREFIX,
    auth: 'required',
    async handler(req, res, peer) {
      const admission = ctx.connection.admit(req)
      if ('rejection' in admission) {
        json(res, admission.rejection, { code: 'WEILAI_UNAUTHORIZED', message: 'WeiLai access requires an authenticated owner.' })
        return
      }
      if (peer?.id !== admission.peer.id || !isOwner(admission.peer.principal)) {
        json(res, 403, { code: 'WEILAI_FORBIDDEN', message: 'WeiLai access requires an authenticated owner.' })
        return
      }
      const url = new URL(req.url ?? '/', 'http://localhost')
      const pathname = url.pathname.slice(WEILAI_API_PREFIX.length)
      const abortInput = (): void => { if (!req.complete) req.destroy() }
      signal.addEventListener('abort', abortInput, { once: true })
      try {
        signal.throwIfAborted()
        let result: unknown
        switch (`${req.method} ${pathname}`) {
          case 'GET /status':
            result = auth.status()
            break
          case 'GET /public-settings': {
            let base: string
            try {
              base = normalizeWeilaiBaseUrl(url.searchParams.get('baseUrl') ?? auth.getConfig()?.baseUrl)
            } catch (cause) {
              throw new WeilaiError('Enter a valid WeiLai site URL.', 'WEILAI_INVALID_URL', 400, { cause })
            }
            result = await fetchWeilaiPublicSettings(base, fetchFn)
            break
          }
          case 'POST /login/account':
            result = await auth.signInAccount(await body(req, accountLogin))
            break
          case 'POST /register/send-code':
            result = await auth.sendVerifyCode(await body(req, sendCode))
            break
          case 'POST /register':
            result = await auth.registerAccount(await body(req, registerAccount))
            break
          case 'POST /login/2fa':
            result = await auth.signIn2FA(await body(req, secondFactor))
            break
          case 'POST /login/apikey':
            result = await auth.signInApiKey(await body(req, apiKeyLogin))
            break
          case 'POST /logout':
            result = await auth.signOut()
            break
          case 'GET /keys':
            result = await keyDirectory(auth, fetchFn)
            break
          case 'POST /keys':
            result = { key: await auth.createKey(await body(req, createKey)) }
            break
          case 'POST /keys/select':
            result = await auth.selectKeys(await body(req, selectKeys))
            break
          case 'POST /refresh':
            result = await auth.refresh()
            break
          case 'GET /collab':
            result = await collab.getState()
            break
          case 'POST /collab': {
            const config = await body(req, weilaiCollabConfigSchema)
            signal.throwIfAborted()
            result = await collab.save(config)
            break
          }
          case 'POST /collab/auto-assign':
            result = await collab.autoAssign()
            break
          case 'GET /remote':
            result = await remote.getState()
            break
          case 'POST /remote': {
            const patch = await body(req, weilaiRemoteUpdateSchema)
            signal.throwIfAborted()
            result = await remote.update(patch)
            break
          }
          case 'POST /remote/rotate-code':
            result = await remote.rotatePairingCode()
            break
          case 'GET /image/models':
            result = await imageModels(auth, fetchFn)
            break
          case 'GET /image/history':
            result = { items: await listWeilaiImageHistory(outputDir) }
            break
          case 'POST /image/generate': {
            const params = await body(req, generate)
            result = await generateWeilaiImage(auth.getConfig(), params, outputDir, fetchFn)
            break
          }
          case 'POST /image/edit': {
            const params = await body(req, edit, imageBodyLimit)
            result = await editWeilaiImage(auth.getConfig(), params, outputDir, fetchFn)
            break
          }
          default: {
            if (req.method === 'DELETE' && pathname.startsWith(remoteDevicePrefix)) {
              const mobileId = decodeURIComponent(pathname.slice(remoteDevicePrefix.length)).trim()
              if (mobileId.length > 0 && mobileId.length <= 128) {
                result = await remote.revokeDevice(mobileId)
                break
              }
            }
            if (req.method === 'DELETE' && pathname.startsWith(historyEntryPrefix)) {
              const filename = pathname.slice(historyEntryPrefix.length)
              if (WEILAI_IMAGE_FILENAME.test(filename)) {
                result = { deleted: await deleteWeilaiImageHistoryEntry(outputDir, filename) }
                break
              }
            }
            const filename = pngPath.exec(pathname)?.[1]
            if (req.method === 'GET' && filename !== undefined) {
              await preview(outputDir, filename, res)
              return
            }
            throw new WeilaiError('WeiLai route not found.', 'WEILAI_NOT_FOUND', 404)
          }
        }
        json(res, 200, result)
      } catch (error) {
        if (res.destroyed) return
        if (res.headersSent) {
          res.destroy()
          return
        }
        if (error instanceof WeilaiError) json(res, error.status, { code: error.code, message: error.message })
        else {
          ctx.logger.warn('weilai: an HTTP request could not finish')
          json(res, 500, { code: 'WEILAI_HOST', message: 'WeiLai could not finish the request.' })
        }
      } finally {
        signal.removeEventListener('abort', abortInput)
      }
    },
  }), 'weilai: owner HTTP API')
}
