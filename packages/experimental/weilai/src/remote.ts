/**
 * Desktop Host remote access engine for 未来Ai.
 *
 * Provides two zero-config mobile remote transports without exposing DSH's own
 * loopback listener directly:
 * 1. LAN Bridge Server (`0.0.0.0:<lanPort>`) for ultra-fast same-Wi-Fi control.
 * 2. Outbound Relay Tunnel (`wss://<relayUrl>/tunnel/connect`) for anywhere
 *    4G/5G remote control through the operator's lightweight relay server.
 */
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createServer, request as httpRequest } from 'node:http'
import type { ClientRequest, IncomingMessage, Server, ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { connect as netConnect } from 'node:net'
import type { Duplex } from 'node:stream'
import { hostname, networkInterfaces } from 'node:os'
import { dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { z } from 'zod'
import { WeilaiError } from './errors.ts'
import { openLocalWebSocket, type LocalWebSocketHandle } from './remote-ws-codec.ts'
import { normalizeWeilaiRelayUrl } from './types.ts'
import type {
  WeilaiRemotePairedDevice,
  WeilaiRemotePublicState,
  WeilaiRemoteRelayStatus,
  WeilaiRemoteUpdateRequest,
  WeilaiRemoteVia,
} from './types.ts'

const REMOTE_TUNNEL_COOKIE = 'weilai-remote-tunnel'
const LAN_SESSION_COOKIE = 'weilai_lan_session'
const DEFAULT_LAN_PORT = 3088
const MAX_PAIRED_DEVICES = 32
const PAIR_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const LAST_SEEN_PERSIST_INTERVAL_MS = 60_000
const RELAY_PING_INTERVAL_MS = 20_000
const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'origin',
])

interface StoredPairedDevice extends WeilaiRemotePairedDevice {
  token: string
}

interface StoredRemoteConfig {
  enabled: boolean
  deviceId: string
  deviceSecret: string
  deviceName: string
  pairingCode: string
  lanEnabled: boolean
  lanPort: number
  relayEnabled: boolean
  relayUrl: string
  relaySecret: string
  pairedDevices: StoredPairedDevice[]
}

/** Validation schema for `POST /weilai/api/remote`. */
export const weilaiRemoteUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  deviceName: z.string().trim().min(1).max(64).optional(),
  lanEnabled: z.boolean().optional(),
  lanPort: z.number().int().min(0).max(65535).optional(),
  relayEnabled: z.boolean().optional(),
  relayUrl: z.string().max(512).optional(),
  relaySecret: z.string().max(256).optional(),
})

const storedDeviceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  token: z.string().min(16),
  via: z.enum(['lan', 'relay']),
  createdAt: z.string(),
  lastSeenAt: z.string(),
})

const storedConfigSchema = z.object({
  enabled: z.boolean().default(false),
  deviceId: z.string().min(8).max(64),
  deviceSecret: z.string().min(16),
  deviceName: z.string().min(1).max(80),
  pairingCode: z.string().min(4).max(32),
  lanEnabled: z.boolean().default(true),
  lanPort: z.number().int().min(0).max(65535).default(DEFAULT_LAN_PORT),
  relayEnabled: z.boolean().default(true),
  relayUrl: z.string().default(''),
  relaySecret: z.string().default(''),
  pairedDevices: z.array(storedDeviceSchema).default([]),
})

function randomBase64Url(bytes: number): string {
  return randomBytes(bytes).toString('base64url')
}

function generatePairingCode(length = 8): string {
  const bytes = randomBytes(length)
  let code = ''
  for (let i = 0; i < length; i++) {
    const idx = (bytes[i] ?? 0) % PAIR_CODE_ALPHABET.length
    code += PAIR_CODE_ALPHABET.charAt(idx)
  }
  return code
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function defaultDeviceName(): string {
  const host = hostname().replace(/\.local$/i, '').trim()
  return (host || '未来Ai 电脑端').slice(0, 64)
}

function createDefaultConfig(): StoredRemoteConfig {
  return {
    enabled: false,
    deviceId: `wl_${randomBase64Url(12)}`,
    deviceSecret: randomBase64Url(32),
    deviceName: defaultDeviceName(),
    pairingCode: generatePairingCode(8),
    lanEnabled: true,
    lanPort: DEFAULT_LAN_PORT,
    relayEnabled: true,
    relayUrl: '',
    relaySecret: '',
    pairedDevices: [],
  }
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  return ba.length === bb.length && timingSafeEqual(ba, bb)
}

function parseCookieHeader(header: string | undefined): Map<string, string> {
  const result = new Map<string, string>()
  if (!header) return result
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const key = part.slice(0, eq).trim()
    const value = part.slice(eq + 1).trim()
    if (!result.has(key)) result.set(key, value)
  }
  return result
}

function discoverLanAddresses(): string[] {
  const ifaces = networkInterfaces()
  const addresses: string[] = []
  for (const list of Object.values(ifaces)) {
    if (!list) continue
    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal) continue
      if (info.address.startsWith('169.254.')) continue
      addresses.push(info.address)
    }
  }
  // Prefer typical private LAN subnets first (192.168.*, 10.*, 172.16-31.*)
  return [...new Set(addresses)].sort((a, b) => lanRank(a) - lanRank(b))
}

function lanRank(ip: string): number {
  if (ip.startsWith('192.168.')) return 0
  if (ip.startsWith('10.')) return 1
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2
  return 3
}

function toWebSocketUrl(httpBaseUrl: string): string {
  const url = new URL(httpBaseUrl)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/tunnel/connect`
  return url.toString()
}

function corsHeaders(req: IncomingMessage): Record<string, string> {
  const origin = typeof req.headers.origin === 'string' && req.headers.origin ? req.headers.origin : '*'
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, x-weilai-mobile-token',
    vary: 'Origin',
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders: Record<string, string> = {}): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  })
  res.end(JSON.stringify(payload))
}

async function readJsonBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = chunk instanceof Uint8Array ? chunk : Buffer.from(String(chunk), 'utf8')
    total += buf.length
    if (total > maxBytes) throw new Error('Request body too large')
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks, total).toString('utf8').trim()
  if (!text) return {}
  const parsed: unknown = JSON.parse(text)
  return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
}

/** Host options for overriding bind host / local target in tests. */
export interface WeilaiRemoteOptions {
  /** Override persistence file path. Defaults to `$DSH_HOME/weilai-remote.json`. */
  filePath?: string | undefined
  /** Override LAN bind host. Defaults to `0.0.0.0`. */
  lanBindHost?: string | undefined
  /** Override local upstream target resolver (useful for unit tests). */
  resolveLocalTarget?: (() => { protocol: 'http:' | 'https:'; host: string; port: number } | undefined) | undefined
}

/**
 * Manages desktop remote access: persistent pairing credentials, LAN bridge,
 * outbound relay tunnel, and instant per-mobile revocation.
 */
export class WeilaiRemoteManager {
  readonly #ctx: Context
  readonly #filePath: string
  readonly #lanBindHost: string
  readonly #resolveLocalTarget: () => { protocol: 'http:' | 'https:'; host: string; port: number } | undefined
  readonly #tunnelSecret: string
  readonly #remotePeer: ReturnType<Context['connection']['createPeer']>
  readonly #activeLanSockets = new Map<string, Set<Duplex>>()
  readonly #activeRelayWs = new Map<string, Set<LocalWebSocketHandle>>()
  readonly #relayHttpReqs = new Map<string, ClientRequest>()
  readonly #relayWsByStream = new Map<string, { handle: LocalWebSocketHandle; mobileId: string }>()

  #config: StoredRemoteConfig = createDefaultConfig()
  #loaded = false
  #disposed = false
  #lanServer: Server | undefined
  #lanActivePort: number | undefined
  #lanError: string | undefined
  #relayWs: WebSocket | undefined
  #relayStatus: WeilaiRemoteRelayStatus = 'disabled'
  #relayError: string | undefined
  #relayReconnectTimer: ReturnType<typeof setTimeout> | undefined
  #relayPingTimer: ReturnType<typeof setInterval> | undefined
  #relayBackoffMs = 2000
  #lastSeenPersistAt = 0
  #saveQueue: Promise<void> = Promise.resolve()

  constructor(ctx: Context, options: WeilaiRemoteOptions = {}) {
    this.#ctx = ctx
    this.#filePath = options.filePath ?? dshHomePath('weilai-remote.json')
    this.#lanBindHost = options.lanBindHost ?? '0.0.0.0'
    this.#resolveLocalTarget = options.resolveLocalTarget ?? (() => {
      const port = ctx.get('webServer')?.port
      if (port === undefined) return undefined
      return { protocol: ctx.webServer.protocol, host: '127.0.0.1', port }
    })
    this.#tunnelSecret = randomBase64Url(32)
    this.#remotePeer = ctx.connection.createPeer({ principal: { kind: 'owner' } })

    const expected = Buffer.from(this.#tunnelSecret, 'ascii')
    ctx.effect(() => ctx.connection.authentication.register({
      authenticate: (request) => {
        if (!this.#config.enabled || this.#disposed) return undefined
        const rawCookie = request.headers instanceof Headers ? request.headers.get('cookie') : request.headers.cookie
        const cookieStr = Array.isArray(rawCookie) ? rawCookie.join('; ') : rawCookie
        if (typeof cookieStr !== 'string') return undefined
        const value = parseCookieHeader(cookieStr).get(REMOTE_TUNNEL_COOKIE)
        if (value === undefined) return undefined
        const actual = Buffer.from(value, 'ascii')
        return actual.length === expected.length && timingSafeEqual(actual, expected) ? this.#remotePeer : undefined
      },
    }), 'weilai: remote tunnel authentication')
  }

  /** Load persisted settings and bring up configured transports if enabled. */
  async start(): Promise<void> {
    await this.#ensureLoaded()
    await this.#reconcileTransports()
  }

  /** Return browser-safe remote state including QR pairing payload. */
  async getState(): Promise<WeilaiRemotePublicState> {
    await this.#ensureLoaded()
    return this.#publicState()
  }

  /** Update remote access settings and reconcile LAN/Relay transports. */
  async update(patch: WeilaiRemoteUpdateRequest): Promise<WeilaiRemotePublicState> {
    await this.#ensureLoaded()
    let relayUrl = this.#config.relayUrl
    if (patch.relayUrl !== undefined) {
      try {
        relayUrl = normalizeWeilaiRelayUrl(patch.relayUrl)
      } catch (cause) {
        throw new WeilaiError('Enter a valid HTTP or HTTPS relay server URL.', 'WEILAI_INVALID_URL', 400, { cause })
      }
    }
    const prevRelayUrl = this.#config.relayUrl
    const prevRelaySecret = this.#config.relaySecret
    const prevLanPort = this.#config.lanPort
    const prevName = this.#config.deviceName

    this.#config = {
      ...this.#config,
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.deviceName !== undefined ? { deviceName: patch.deviceName.trim() } : {}),
      ...(patch.lanEnabled !== undefined ? { lanEnabled: patch.lanEnabled } : {}),
      ...(patch.lanPort !== undefined ? { lanPort: patch.lanPort } : {}),
      ...(patch.relayEnabled !== undefined ? { relayEnabled: patch.relayEnabled } : {}),
      relayUrl,
      ...(patch.relaySecret !== undefined ? { relaySecret: patch.relaySecret.trim() } : {}),
    }
    await this.#persist()

    if (prevLanPort !== this.#config.lanPort) {
      await this.#stopLanServer()
    }
    if (prevRelayUrl !== this.#config.relayUrl || prevRelaySecret !== this.#config.relaySecret) {
      this.#stopRelayClient()
    } else if (prevName !== this.#config.deviceName && this.#relayWs?.readyState === WebSocket.OPEN) {
      this.#relayWs.send(JSON.stringify({ type: 'update_meta', deviceName: this.#config.deviceName }))
    }

    await this.#reconcileTransports()
    return this.#publicState()
  }

  /** Regenerate the pairing code without disconnecting already paired phones. */
  async rotatePairingCode(): Promise<WeilaiRemotePublicState> {
    await this.#ensureLoaded()
    this.#config = { ...this.#config, pairingCode: generatePairingCode(8) }
    await this.#persist()
    return this.#publicState()
  }

  /** Revoke one paired mobile device immediately and terminate its live sockets. */
  async revokeDevice(mobileId: string): Promise<WeilaiRemotePublicState> {
    await this.#ensureLoaded()
    const next = this.#config.pairedDevices.filter(d => d.id !== mobileId)
    this.#config = { ...this.#config, pairedDevices: next }
    await this.#persist()
    this.#terminateMobileSockets(mobileId)
    return this.#publicState()
  }

  /** Shut down LAN server, relay tunnel, and active proxied connections. */
  async dispose(): Promise<void> {
    this.#disposed = true
    this.#stopRelayClient()
    await this.#stopLanServer()
    for (const id of [...this.#activeLanSockets.keys(), ...this.#activeRelayWs.keys()]) {
      this.#terminateMobileSockets(id)
    }
  }

  /** Expose the current ephemeral tunnel cookie string for tests. */
  getTunnelCookieForTest(): string {
    return `${REMOTE_TUNNEL_COOKIE}=${this.#tunnelSecret}`
  }

  async #ensureLoaded(): Promise<void> {
    if (this.#loaded) return
    this.#loaded = true
    try {
      const raw = await readFile(this.#filePath, 'utf8')
      const parsed = storedConfigSchema.safeParse(JSON.parse(raw))
      if (parsed.success) {
        this.#config = parsed.data
        return
      }
    } catch {
      // Missing or invalid file; create fresh defaults below.
    }
    this.#config = createDefaultConfig()
    await this.#persist().catch(() => undefined)
  }

  #persist(): Promise<void> {
    const snapshot = JSON.stringify(this.#config, null, 2)
    this.#saveQueue = this.#saveQueue.then(async () => {
      const dir = dirname(this.#filePath)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const tempPath = `${this.#filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
      try {
        await writeFile(tempPath, snapshot, { encoding: 'utf8', mode: 0o600 })
        await chmod(tempPath, 0o600).catch(() => undefined)
        await rename(tempPath, this.#filePath)
      } catch (err) {
        await rm(tempPath, { force: true }).catch(() => undefined)
        throw err
      }
    })
    return this.#saveQueue
  }

  #publicState(): WeilaiRemotePublicState {
    const lanPort = this.#lanActivePort
    const lanUrls = this.#config.enabled && this.#config.lanEnabled && lanPort !== undefined
      ? discoverLanAddresses().map(ip => `http://${ip}:${String(lanPort)}`)
      : []
    const relayUrl = this.#config.relayUrl || undefined
    const pairingPayload = {
      v: 1 as const,
      deviceId: this.#config.deviceId,
      deviceName: this.#config.deviceName,
      code: this.#config.pairingCode,
      ...(relayUrl ? { relayUrl } : {}),
      lanUrls,
    }

    let directPairUrl: string | undefined
    if (this.#config.enabled) {
      if (this.#config.relayEnabled && relayUrl) {
        directPairUrl = `${relayUrl}/__pair?device=${encodeURIComponent(this.#config.deviceId)}&code=${encodeURIComponent(this.#config.pairingCode)}`
      } else if (lanUrls[0]) {
        directPairUrl = `${lanUrls[0]}/__pair?code=${encodeURIComponent(this.#config.pairingCode)}`
      }
    }

    return {
      enabled: this.#config.enabled,
      deviceId: this.#config.deviceId,
      deviceName: this.#config.deviceName,
      pairingCode: this.#config.pairingCode,
      lanEnabled: this.#config.lanEnabled,
      lanPort: this.#config.lanPort,
      ...(lanPort !== undefined ? { lanActivePort: lanPort } : {}),
      lanUrls,
      ...(this.#lanError ? { lanError: this.#lanError } : {}),
      relayEnabled: this.#config.relayEnabled,
      relayUrl: this.#config.relayUrl,
      hasRelaySecret: this.#config.relaySecret.length > 0,
      relayStatus: this.#relayStatus,
      ...(this.#relayError ? { relayError: this.#relayError } : {}),
      pairedDevices: this.#config.pairedDevices.map(({ id, name, via, createdAt, lastSeenAt }) => ({
        id, name, via, createdAt, lastSeenAt,
      })),
      pairingPayload,
      ...(directPairUrl ? { directPairUrl } : {}),
    }
  }

  #findPairedDeviceByToken(token: string | undefined): StoredPairedDevice | undefined {
    if (!token || !this.#config.enabled) return undefined
    const device = this.#config.pairedDevices.find(item => safeEqual(item.token, token))
    if (device) {
      device.lastSeenAt = new Date().toISOString()
      const now = Date.now()
      if (now - this.#lastSeenPersistAt > LAST_SEEN_PERSIST_INTERVAL_MS) {
        this.#lastSeenPersistAt = now
        void this.#persist().catch(() => undefined)
      }
    }
    return device
  }

  async #authorizePairing(code: string, mobileName: string, via: WeilaiRemoteVia): Promise<
    { ok: true; mobileId: string; mobileToken: string; deviceName: string }
    | { ok: false; code: string; message: string }
  > {
    if (!this.#config.enabled) {
      return { ok: false, code: 'REMOTE_DISABLED', message: '电脑端尚未开启手机远程控制。' }
    }
    const normalizedCode = code.trim().toUpperCase()
    if (!normalizedCode || !safeEqual(normalizedCode, this.#config.pairingCode.toUpperCase())) {
      return { ok: false, code: 'INVALID_CODE', message: '配对码不正确或已更新，请重新扫码。' }
    }
    const now = new Date().toISOString()
    const cleanName = (mobileName.trim() || '未来Ai 手机端').slice(0, 64)
    const entry: StoredPairedDevice = {
      id: randomUUID(),
      name: cleanName,
      token: randomBase64Url(32),
      via,
      createdAt: now,
      lastSeenAt: now,
    }
    const pairedDevices = [entry, ...this.#config.pairedDevices].slice(0, MAX_PAIRED_DEVICES)
    this.#config = { ...this.#config, pairedDevices }
    await this.#persist()
    return { ok: true, mobileId: entry.id, mobileToken: entry.token, deviceName: this.#config.deviceName }
  }

  #terminateMobileSockets(mobileId: string): void {
    const lanSet = this.#activeLanSockets.get(mobileId)
    if (lanSet) {
      for (const sock of lanSet) sock.destroy()
      this.#activeLanSockets.delete(mobileId)
    }
    const relaySet = this.#activeRelayWs.get(mobileId)
    if (relaySet) {
      for (const handle of relaySet) handle.close(4001, 'Device revoked')
      this.#activeRelayWs.delete(mobileId)
    }
  }

  async #reconcileTransports(): Promise<void> {
    if (this.#disposed || !this.#config.enabled) {
      await this.#stopLanServer()
      this.#stopRelayClient()
      this.#relayStatus = 'disabled'
      this.#relayError = undefined
      return
    }

    if (this.#config.lanEnabled) {
      await this.#ensureLanServer()
    } else {
      await this.#stopLanServer()
    }

    if (this.#config.relayEnabled) {
      if (!this.#config.relayUrl) {
        this.#stopRelayClient()
        this.#relayStatus = 'unconfigured'
        this.#relayError = undefined
      } else if (!this.#relayWs || (this.#relayWs.readyState !== WebSocket.OPEN && this.#relayWs.readyState !== WebSocket.CONNECTING)) {
        this.#connectRelay()
      }
    } else {
      this.#stopRelayClient()
      this.#relayStatus = 'disabled'
      this.#relayError = undefined
    }
  }

  // =========================================================================
  // LAN Bridge Server (HTTP + SSE + WebSocket upgrade)
  // =========================================================================

  async #ensureLanServer(): Promise<void> {
    if (this.#lanServer) return
    this.#lanError = undefined
    const server = createServer((req, res) => {
      void this.#handleLanHttp(req, res)
    })
    server.on('upgrade', (req, socket, head) => {
      this.#handleLanUpgrade(req, socket, head)
    })

    const tryListen = (port: number): Promise<number> => new Promise((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException): void => {
        server.off('listening', onListening)
        reject(err)
      }
      const onListening = (): void => {
        server.off('error', onError)
        const addr = server.address()
        resolve(typeof addr === 'object' && addr !== null ? addr.port : port)
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(port, this.#lanBindHost)
    })

    try {
      let boundPort: number
      try {
        boundPort = await tryListen(this.#config.lanPort)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE' && this.#config.lanPort !== 0) {
          boundPort = await tryListen(0)
        } else {
          throw err
        }
      }
      this.#lanServer = server
      this.#lanActivePort = boundPort
      this.#lanError = undefined
    } catch (err) {
      server.close()
      this.#lanError = err instanceof Error ? err.message : 'Unable to start LAN bridge'
      this.#ctx.logger.warn(`weilai-remote: failed to bind LAN server: ${this.#lanError}`)
    }
  }

  async #stopLanServer(): Promise<void> {
    const server = this.#lanServer
    this.#lanServer = undefined
    this.#lanActivePort = undefined
    this.#lanError = undefined
    if (!server) return
    for (const set of this.#activeLanSockets.values()) {
      for (const sock of set) sock.destroy()
    }
    this.#activeLanSockets.clear()
    await new Promise<void>((resolve) => {
      server.close(() => { resolve() })
    })
  }

  async #handleLanHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://lan.local')
    const cors = corsHeaders(req)

    if (req.method === 'OPTIONS' && (url.pathname.startsWith('/api/') || url.pathname.startsWith('/__weilai_remote__/'))) {
      res.writeHead(204, cors)
      res.end()
      return
    }

    if (url.pathname === '/__weilai_remote__/ping' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        deviceId: this.#config.deviceId,
        deviceName: this.#config.deviceName,
        via: 'lan',
      }, cors)
      return
    }

    if (url.pathname === '/api/pair' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req)
        const code = typeof body.code === 'string' ? body.code : ''
        const mobileName = typeof body.mobileName === 'string' ? body.mobileName : '未来Ai 手机端'
        const result = await this.#authorizePairing(code, mobileName, 'lan')
        if (!result.ok) {
          sendJson(res, 401, result, cors)
          return
        }
        sendJson(res, 200, {
          ok: true,
          deviceId: this.#config.deviceId,
          deviceName: result.deviceName,
          mobileId: result.mobileId,
          mobileToken: result.mobileToken,
        }, {
          ...cors,
          'set-cookie': `${LAN_SESSION_COOKIE}=${result.mobileToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
        })
      } catch (err) {
        sendJson(res, 400, { ok: false, code: 'INVALID_BODY', message: err instanceof Error ? err.message : '配对请求格式错误' }, cors)
      }
      return
    }

    if (url.pathname === '/__pair' && req.method === 'GET') {
      const code = url.searchParams.get('code') ?? ''
      const mobileName = url.searchParams.get('name') ?? '局域网手机浏览器'
      const result = await this.#authorizePairing(code, mobileName, 'lan')
      if (!result.ok) {
        sendJson(res, 401, result)
        return
      }
      res.writeHead(302, {
        'set-cookie': `${LAN_SESSION_COOKIE}=${result.mobileToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
        location: '/',
        'cache-control': 'no-store',
      })
      res.end()
      return
    }

    if (url.pathname === '/__session' && req.method === 'GET') {
      const token = url.searchParams.get('token') ?? ''
      const device = this.#findPairedDeviceByToken(token)
      if (!device) {
        sendJson(res, 401, { ok: false, code: 'REVOKED', message: '此手机的远程授权已被电脑端撤销，请重新扫码配对。' })
        return
      }
      res.writeHead(302, {
        'set-cookie': `${LAN_SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
        location: '/',
        'cache-control': 'no-store',
      })
      res.end()
      return
    }

    const token = parseCookieHeader(req.headers.cookie).get(LAN_SESSION_COOKIE)
      ?? (typeof req.headers['x-weilai-mobile-token'] === 'string' ? req.headers['x-weilai-mobile-token'] : undefined)
    const device = this.#findPairedDeviceByToken(token)
    if (!device) {
      sendJson(res, 401, { ok: false, code: 'SESSION_REQUIRED', message: '请先扫描电脑端二维码完成配对。' })
      return
    }

    const target = this.#resolveLocalTarget()
    if (!target) {
      sendJson(res, 503, { ok: false, code: 'HOST_UNAVAILABLE', message: '电脑端主服务尚未就绪。' })
      return
    }

    const upstreamHeaders = this.#buildLocalHeaders(req.headers, target)
    const reqFn = target.protocol === 'https:' ? httpsRequest : httpRequest
    const upstream = reqFn({
      hostname: target.host,
      port: target.port,
      path: req.url ?? '/',
      method: req.method ?? 'GET',
      headers: upstreamHeaders,
    }, (upRes) => {
      const filtered: Record<string, string | string[]> = {}
      for (const [k, v] of Object.entries(upRes.headers)) {
        const lower = k.toLowerCase()
        if (lower === 'set-cookie' || lower === 'connection') continue
        if (v !== undefined) filtered[lower] = v
      }
      res.writeHead(upRes.statusCode ?? 502, filtered)
      upRes.pipe(res)
    })

    upstream.on('error', () => {
      if (!res.headersSent) sendJson(res, 502, { ok: false, code: 'UPSTREAM_ERROR', message: '无法连接电脑端服务。' })
      else if (!res.writableEnded) res.end()
    })
    res.on('close', () => {
      if (!res.writableEnded) upstream.destroy()
    })
    req.pipe(upstream)
  }

  #handleLanUpgrade(req: IncomingMessage, clientSocket: Duplex, head: Buffer): void {
    const url = new URL(req.url ?? '/', 'http://lan.local')
    const token = parseCookieHeader(req.headers.cookie).get(LAN_SESSION_COOKIE)
      ?? url.searchParams.get('token')
      ?? undefined
    const device = this.#findPairedDeviceByToken(token)
    if (!device) {
      clientSocket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      return
    }
    const target = this.#resolveLocalTarget()
    if (!target) {
      clientSocket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
      return
    }

    const upstreamSocket = netConnect({ host: target.host, port: target.port }, () => {
      const headers = this.#buildLocalHeaders(req.headers, target, true)
      const lines = [`${req.method ?? 'GET'} ${req.url ?? '/'} HTTP/1.1`]
      for (const [k, v] of Object.entries(headers)) {
        if (Array.isArray(v)) {
          for (const entry of v) lines.push(`${k}: ${entry}`)
        } else {
          lines.push(`${k}: ${v}`)
        }
      }
      lines.push('', '')
      upstreamSocket.write(lines.join('\r\n'))
      if (head.length > 0) upstreamSocket.write(head)
      clientSocket.pipe(upstreamSocket)
      upstreamSocket.pipe(clientSocket)
    })

    let set = this.#activeLanSockets.get(device.id)
    if (!set) {
      set = new Set()
      this.#activeLanSockets.set(device.id, set)
    }
    set.add(clientSocket)
    set.add(upstreamSocket)

    const trackedSet = set
    const cleanup = (): void => {
      trackedSet.delete(clientSocket)
      trackedSet.delete(upstreamSocket)
      if (trackedSet.size === 0) this.#activeLanSockets.delete(device.id)
      if (!clientSocket.destroyed) clientSocket.destroy()
      if (!upstreamSocket.destroyed) upstreamSocket.destroy()
    }
    clientSocket.once('close', cleanup)
    clientSocket.once('error', cleanup)
    upstreamSocket.once('close', cleanup)
    upstreamSocket.once('error', cleanup)
  }

  #buildLocalHeaders(
    incoming: Record<string, string | string[] | undefined>,
    target: { protocol: 'http:' | 'https:'; host: string; port: number },
    preserveUpgrade = false,
  ): Record<string, string | string[]> {
    const hostAuthority = `${target.host}:${String(target.port)}`
    const out: Record<string, string | string[]> = {
      host: hostAuthority,
      origin: `${target.protocol}//${hostAuthority}`,
      cookie: `${REMOTE_TUNNEL_COOKIE}=${this.#tunnelSecret}`,
    }
    for (const [k, v] of Object.entries(incoming)) {
      const lower = k.toLowerCase()
      if (v === undefined || lower === 'cookie' || lower === 'x-weilai-mobile-token' || lower === 'x-weilai-relay-session') continue
      if (HOP_BY_HOP.has(lower)) {
        if (preserveUpgrade && (lower === 'connection' || lower === 'upgrade')) out[lower] = v
        continue
      }
      out[lower] = v
    }
    return out
  }

  // =========================================================================
  // Outbound Relay Tunnel Client (HTTP + SSE + WebSocket multiplexing)
  // =========================================================================

  #connectRelay(): void {
    this.#stopRelayClient()
    if (this.#disposed || !this.#config.enabled || !this.#config.relayEnabled || !this.#config.relayUrl) {
      this.#relayStatus = this.#config.enabled && this.#config.relayEnabled ? 'unconfigured' : 'disabled'
      return
    }

    let wsUrl: string
    try {
      wsUrl = toWebSocketUrl(this.#config.relayUrl)
    } catch (err) {
      this.#relayStatus = 'error'
      this.#relayError = err instanceof Error ? err.message : 'Invalid relay URL'
      return
    }

    this.#relayStatus = 'connecting'
    this.#relayError = undefined

    const ws = new WebSocket(wsUrl)
    this.#relayWs = ws

    ws.addEventListener('open', () => {
      if (this.#relayWs !== ws) return
      ws.send(JSON.stringify({
        type: 'register',
        deviceId: this.#config.deviceId,
        secret: this.#config.deviceSecret,
        deviceName: this.#config.deviceName,
        ...(this.#config.relaySecret ? { relaySecret: this.#config.relaySecret } : {}),
      }))
      this.#relayPingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping', t: Date.now() }))
        }
      }, RELAY_PING_INTERVAL_MS)
      this.#relayPingTimer.unref()
    })

    ws.addEventListener('message', (event) => {
      if (this.#relayWs !== ws || typeof event.data !== 'string') return
      let msg: Record<string, unknown>
      try {
        const parsed: unknown = JSON.parse(event.data)
        if (typeof parsed !== 'object' || parsed === null) return
        msg = parsed as Record<string, unknown>
      } catch {
        return
      }
      void this.#handleRelayMessage(ws, msg)
    })

    ws.addEventListener('error', () => {
      if (this.#relayWs !== ws) return
      this.#relayStatus = 'error'
      this.#relayError = '无法连接到中转服务器，正在自动重试…'
    })

    ws.addEventListener('close', (event) => {
      if (this.#relayWs !== ws) return
      this.#cleanupRelayStreams()
      this.#relayWs = undefined
      if (this.#relayPingTimer) {
        clearInterval(this.#relayPingTimer)
        this.#relayPingTimer = undefined
      }
      if (this.#disposed || !this.#config.enabled || !this.#config.relayEnabled || !this.#config.relayUrl) {
        this.#relayStatus = 'disabled'
        return
      }
      if (event.code === 4003) {
        this.#relayStatus = 'error'
        this.#relayError = '中转服务器拒绝接入（请检查中转访问密钥）。'
      } else {
        this.#relayStatus = 'connecting'
        this.#relayError = event.reason ? `连接断开：${event.reason}` : '与中转服务器连接中断，正在重连…'
      }
      const delay = this.#relayBackoffMs
      this.#relayBackoffMs = Math.min(this.#relayBackoffMs * 2, 30_000)
      this.#relayReconnectTimer = setTimeout(() => {
        this.#relayReconnectTimer = undefined
        this.#connectRelay()
      }, delay)
      this.#relayReconnectTimer.unref()
    })
  }

  #stopRelayClient(): void {
    if (this.#relayReconnectTimer) {
      clearTimeout(this.#relayReconnectTimer)
      this.#relayReconnectTimer = undefined
    }
    if (this.#relayPingTimer) {
      clearInterval(this.#relayPingTimer)
      this.#relayPingTimer = undefined
    }
    this.#cleanupRelayStreams()
    const ws = this.#relayWs
    this.#relayWs = undefined
    if (ws) {
      try { ws.close(1000, 'Disabled') } catch { /* ignore */ }
    }
  }

  #cleanupRelayStreams(): void {
    for (const req of this.#relayHttpReqs.values()) req.destroy()
    this.#relayHttpReqs.clear()
    for (const entry of this.#relayWsByStream.values()) entry.handle.close(1001, 'Tunnel closed')
    this.#relayWsByStream.clear()
    this.#activeRelayWs.clear()
  }

  #sendRelay(ws: WebSocket, payload: Record<string, unknown>): void {
    if (this.#relayWs === ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload))
    }
  }

  async #handleRelayMessage(ws: WebSocket, msg: Record<string, unknown>): Promise<void> {
    const type = typeof msg.type === 'string' ? msg.type : ''
    switch (type) {
      case 'registered':
        this.#relayStatus = 'connected'
        this.#relayError = undefined
        this.#relayBackoffMs = 2000
        break

      case 'pong':
        break

      case 'internal_req': {
        const id = asString(msg.id)
        const action = asString(msg.action)
        const payload = (typeof msg.payload === 'object' && msg.payload !== null ? msg.payload : {}) as Record<string, unknown>
        if (action === 'pair') {
          const code = typeof payload.code === 'string' ? payload.code : ''
          const mobileName = typeof payload.mobileName === 'string' ? payload.mobileName : '未来Ai 手机端'
          const result = await this.#authorizePairing(code, mobileName, 'relay')
          this.#sendRelay(ws, { type: 'internal_res', id, result })
        } else if (action === 'verify') {
          const mobileToken = typeof payload.mobileToken === 'string' ? payload.mobileToken : ''
          const device = this.#findPairedDeviceByToken(mobileToken)
          this.#sendRelay(ws, {
            type: 'internal_res',
            id,
            result: device ? { ok: true, mobileId: device.id, deviceName: this.#config.deviceName } : { ok: false },
          })
        } else {
          this.#sendRelay(ws, { type: 'internal_res', id, error: `Unknown internal action: ${action}` })
        }
        break
      }

      case 'req_start': {
        const id = asString(msg.id)
        const mobileToken = typeof msg.mobileToken === 'string' ? msg.mobileToken : undefined
        const device = this.#findPairedDeviceByToken(mobileToken)
        if (!device) {
          this.#sendRelay(ws, { type: 'res_error', id, status: 401, code: 'REVOKED', message: '此手机授权已失效，请重新扫码配对。' })
          break
        }
        const target = this.#resolveLocalTarget()
        if (!target) {
          this.#sendRelay(ws, { type: 'res_error', id, status: 503, code: 'HOST_UNAVAILABLE', message: '电脑端主服务尚未就绪。' })
          break
        }
        const incomingHeaders = (typeof msg.headers === 'object' && msg.headers !== null
          ? msg.headers
          : {}) as Record<string, string | string[] | undefined>
        const headers = this.#buildLocalHeaders(incomingHeaders, target)
        const reqFn = target.protocol === 'https:' ? httpsRequest : httpRequest
        const upstream = reqFn({
          hostname: target.host,
          port: target.port,
          path: typeof msg.url === 'string' ? msg.url : '/',
          method: typeof msg.method === 'string' ? msg.method : 'GET',
          headers,
        }, (upRes) => {
          this.#sendRelay(ws, {
            type: 'res_head',
            id,
            status: upRes.statusCode ?? 200,
            headers: upRes.headers,
          })
          upRes.on('data', (chunk: Buffer) => {
            this.#sendRelay(ws, { type: 'res_chunk', id, data: chunk.toString('base64') })
          })
          upRes.on('end', () => {
            this.#relayHttpReqs.delete(id)
            this.#sendRelay(ws, { type: 'res_end', id })
          })
          upRes.on('error', () => {
            this.#relayHttpReqs.delete(id)
            this.#sendRelay(ws, { type: 'res_end', id })
          })
        })
        upstream.on('error', () => {
          this.#relayHttpReqs.delete(id)
          this.#sendRelay(ws, { type: 'res_error', id, status: 502, code: 'UPSTREAM_ERROR', message: '电脑端服务请求失败。' })
        })
        this.#relayHttpReqs.set(id, upstream)
        break
      }

      case 'req_chunk': {
        const upstream = this.#relayHttpReqs.get(asString(msg.id))
        if (upstream && typeof msg.data === 'string' && msg.data.length > 0) {
          upstream.write(Buffer.from(msg.data, 'base64'))
        }
        break
      }

      case 'req_end': {
        const upstream = this.#relayHttpReqs.get(asString(msg.id))
        if (upstream) upstream.end()
        break
      }

      case 'req_abort': {
        const id = asString(msg.id)
        const upstream = this.#relayHttpReqs.get(id)
        if (upstream) {
          this.#relayHttpReqs.delete(id)
          upstream.destroy()
        }
        break
      }

      case 'ws_open': {
        const id = asString(msg.id)
        const mobileToken = typeof msg.mobileToken === 'string' ? msg.mobileToken : undefined
        const device = this.#findPairedDeviceByToken(mobileToken)
        if (!device) {
          this.#sendRelay(ws, { type: 'ws_close', id, code: 4001, reason: 'Unauthorized' })
          break
        }
        const target = this.#resolveLocalTarget()
        if (!target) {
          this.#sendRelay(ws, { type: 'ws_close', id, code: 1011, reason: 'Host unavailable' })
          break
        }
        const protocols = Array.isArray(msg.protocols)
          ? msg.protocols.filter((p): p is string => typeof p === 'string')
          : undefined
        const hostAuthority = `${target.host}:${String(target.port)}`
        try {
          const handle = await openLocalWebSocket({
            protocol: target.protocol,
            host: target.host,
            port: target.port,
            path: typeof msg.url === 'string' ? msg.url : '/',
            headers: {
              host: hostAuthority,
              origin: `${target.protocol}//${hostAuthority}`,
              cookie: `${REMOTE_TUNNEL_COOKIE}=${this.#tunnelSecret}`,
            },
            protocols,
            onMessage: (data, isBinary) => {
              this.#sendRelay(ws, {
                type: 'ws_frame',
                id,
                binary: isBinary,
                data: isBinary ? data.toString('base64') : data.toString('utf8'),
              })
            },
            onClose: (code, reason) => {
              const record = this.#relayWsByStream.get(id)
              if (record) {
                this.#relayWsByStream.delete(id)
                const set = this.#activeRelayWs.get(record.mobileId)
                set?.delete(record.handle)
                if (set && set.size === 0) this.#activeRelayWs.delete(record.mobileId)
              }
              this.#sendRelay(ws, { type: 'ws_close', id, code, reason })
            },
            onError: () => { /* handled via onClose */ },
          })
          this.#relayWsByStream.set(id, { handle, mobileId: device.id })
          let set = this.#activeRelayWs.get(device.id)
          if (!set) {
            set = new Set()
            this.#activeRelayWs.set(device.id, set)
          }
          set.add(handle)
          this.#sendRelay(ws, { type: 'ws_opened', id })
        } catch (err) {
          this.#sendRelay(ws, {
            type: 'ws_close',
            id,
            code: 1011,
            reason: err instanceof Error ? err.message.slice(0, 100) : 'Upgrade failed',
          })
        }
        break
      }

      case 'ws_frame': {
        const record = this.#relayWsByStream.get(asString(msg.id))
        if (!record) break
        const frameData = asString(msg.data)
        if (msg.binary) {
          record.handle.send(Buffer.from(frameData, 'base64'), true)
        } else {
          record.handle.send(frameData, false)
        }
        break
      }

      case 'ws_close': {
        const id = asString(msg.id)
        const record = this.#relayWsByStream.get(id)
        if (record) {
          this.#relayWsByStream.delete(id)
          const set = this.#activeRelayWs.get(record.mobileId)
          set?.delete(record.handle)
          if (set && set.size === 0) this.#activeRelayWs.delete(record.mobileId)
          record.handle.close(typeof msg.code === 'number' ? msg.code : 1000, typeof msg.reason === 'string' ? msg.reason : '')
        }
        break
      }

      default:
        break
    }
  }
}
