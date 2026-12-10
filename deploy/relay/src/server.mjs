/**
 * 未来Ai 轻量级远程控制中转服务器 (Relay Server)
 *
 * 架构特点：
 * - 零数据库、纯内存路由：所有设备配对凭证均由用户本地电脑端校验与持久化，中转重启无状态丢失。
 * - 全协议透明透传：支持普通 HTTP、文件上传、SSE 流式对话以及 WebSocket (/api/remote.mux)。
 * - 单域名即可部署：通过 HttpOnly Cookie (`weilai_relay_session`) 自动路由到当前选中的电脑设备，无需泛域名证书。
 */
import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { WebSocketServer, WebSocket } from 'ws'

const RELAY_COOKIE = 'weilai_relay_session'
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/
const MOBILE_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/
const DEFAULT_MAX_BODY_BYTES = 48 * 1024 * 1024
const HEARTBEAT_INTERVAL_MS = 25_000
const HEARTBEAT_TIMEOUT_MS = 65_000
const INTERNAL_RPC_TIMEOUT_MS = 15_000

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
])

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const ba = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  return ba.length === bb.length && timingSafeEqual(ba, bb)
}

function parseCookies(headerValue) {
  const map = new Map()
  if (typeof headerValue !== 'string' || headerValue.length === 0) return map
  for (const part of headerValue.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const val = part.slice(idx + 1).trim()
    if (!map.has(key)) map.set(key, val)
  }
  return map
}

function stripRelayCookie(cookieHeader) {
  if (typeof cookieHeader !== 'string' || cookieHeader.length === 0) return undefined
  const kept = cookieHeader
    .split(';')
    .map(part => part.trim())
    .filter(part => part.length > 0 && !part.startsWith(`${RELAY_COOKIE}=`))
  return kept.length > 0 ? kept.join('; ') : undefined
}

function parseSessionValue(raw) {
  if (typeof raw !== 'string') return undefined
  const dot = raw.indexOf('.')
  if (dot <= 0) return undefined
  const deviceId = raw.slice(0, dot)
  const mobileToken = raw.slice(dot + 1)
  if (!DEVICE_ID_RE.test(deviceId) || !MOBILE_TOKEN_RE.test(mobileToken)) return undefined
  return { deviceId, mobileToken }
}

function extractSession(req, url) {
  const cookies = parseCookies(req.headers.cookie)
  const fromCookie = parseSessionValue(cookies.get(RELAY_COOKIE))
  if (fromCookie) return fromCookie
  const fromHeader = parseSessionValue(req.headers['x-weilai-relay-session'])
  if (fromHeader) return fromHeader
  const fromQuery = parseSessionValue(url.searchParams.get('relay_session'))
  if (fromQuery) return fromQuery
  return undefined
}

function isSecureRequest(req, trustProxy) {
  if (req.socket?.encrypted) return true
  if (!trustProxy) return false
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase()
  return proto === 'https'
}

function buildSessionCookie(deviceId, mobileToken, secure) {
  const parts = [
    `${RELAY_COOKIE}=${deviceId}.${mobileToken}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=2592000',
  ]
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  })
  res.end(body)
}

function corsHeaders(req) {
  const origin = req.headers.origin
  return {
    'access-control-allow-origin': origin || '*',
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, x-weilai-relay-session',
    'vary': 'Origin',
  }
}

function landingHtml(connectedCount) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>未来Ai 远程控制中转服务</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: radial-gradient(circle at 20% 20%, #1c0b6b, #08062a 70%); color: #eef2ff; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif; padding: 24px; box-sizing: border-box; }
    .card { width: min(440px, 100%); background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.14); border-radius: 24px; padding: 28px; backdrop-filter: blur(18px); box-shadow: 0 24px 60px rgba(0,0,0,0.45); }
    h1 { margin: 0 0 8px; font-size: 22px; }
    p { margin: 0 0 14px; color: #c7d2fe; line-height: 1.6; font-size: 14px; }
    .pill { display: inline-flex; align-items: center; gap: 8px; padding: 6px 12px; border-radius: 999px; background: rgba(34,211,238,0.14); color: #67e8f9; font-size: 13px; font-weight: 600; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #22d3ee; box-shadow: 0 0 10px #22d3ee; }
  </style>
</head>
<body>
  <div class="card">
    <h1>未来Ai 远程控制中转</h1>
    <p>服务运行正常。请在电脑端「未来Ai → 设置 → 手机远程控制」中开启远程访问，然后使用手机 App 扫描配对二维码即可随时随地远程发送对话。</p>
    <div class="pill"><span class="dot"></span>当前在线电脑：${connectedCount} 台</div>
  </div>
</body>
</html>`
}

function offlineHtml(deviceId) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>电脑端暂未在线 · 未来Ai</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b082d; color: #eef2ff; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; padding: 24px; }
    .card { width: min(400px, 100%); background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.14); border-radius: 20px; padding: 24px; text-align: center; }
    h2 { margin: 0 0 10px; font-size: 19px; }
    p { margin: 0 0 18px; color: #c7d2fe; font-size: 14px; line-height: 1.6; }
    button { border: none; border-radius: 12px; padding: 10px 20px; background: linear-gradient(135deg, #6366f1, #22d3ee); color: #fff; font-weight: 600; font-size: 14px; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <h2>电脑端暂未在线</h2>
    <p>设备 (${deviceId.slice(0, 8)}…) 当前未连接到中转服务器。请确认电脑端「未来Ai」正在运行并已开启远程控制。</p>
    <button onclick="location.reload()">重新连接</button>
  </div>
</body>
</html>`
}

async function readJsonBody(req, maxBytes = 64 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > maxBytes) throw new Error('BODY_TOO_LARGE')
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks, size).toString('utf8')
  return raw ? JSON.parse(raw) : {}
}

/**
 * Create a 未来Ai Relay HTTP + WebSocket server instance.
 * @param {{ maxBodyBytes?: number; authSecret?: string; trustProxy?: boolean; logger?: Pick<Console, 'info' | 'warn' | 'error'> }} [options]
 */
export function createRelayServer(options = {}) {
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const authSecret = (options.authSecret ?? '').trim()
  const trustProxy = options.trustProxy ?? true
  const logger = options.logger ?? console

  /** @type {Map<string, { deviceId: string, secret: string, deviceName: string, ws: WebSocket, lastSeen: number, httpStreams: Map<string, any>, wsStreams: Map<string, any>, internalCalls: Map<string, any> }>} */
  const tunnels = new Map()
  let nextStreamSeq = 1

  function makeId(prefix) {
    return `${prefix}_${nextStreamSeq++}_${randomBytes(4).toString('hex')}`
  }

  function sendTunnel(tunnel, message) {
    if (tunnel.ws.readyState !== WebSocket.OPEN) return false
    tunnel.ws.send(JSON.stringify(message))
    return true
  }

  function cleanupTunnel(tunnel, reason = 'Device disconnected') {
    if (tunnels.get(tunnel.deviceId) === tunnel) {
      tunnels.delete(tunnel.deviceId)
    }
    for (const pending of tunnel.internalCalls.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error(reason))
    }
    tunnel.internalCalls.clear()

    for (const stream of tunnel.httpStreams.values()) {
      if (!stream.res.headersSent) {
        sendJson(stream.res, 502, { code: 'TUNNEL_CLOSED', message: reason })
      } else if (!stream.res.writableEnded) {
        stream.res.end()
      }
    }
    tunnel.httpStreams.clear()

    for (const wsStream of tunnel.wsStreams.values()) {
      if (wsStream.clientWs.readyState === WebSocket.OPEN || wsStream.clientWs.readyState === WebSocket.CONNECTING) {
        wsStream.clientWs.close(1011, reason.slice(0, 120))
      }
    }
    tunnel.wsStreams.clear()
  }

  function invokeDesktopInternal(tunnel, action, payload) {
    const id = makeId('rpc')
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        tunnel.internalCalls.delete(id)
        reject(new Error('Desktop response timed out'))
      }, INTERNAL_RPC_TIMEOUT_MS)
      tunnel.internalCalls.set(id, { resolve, reject, timer })
      const ok = sendTunnel(tunnel, { type: 'internal_req', id, action, payload })
      if (!ok) {
        clearTimeout(timer)
        tunnel.internalCalls.delete(id)
        reject(new Error('Device tunnel is not open'))
      }
    })
  }

  const wssTunnel = new WebSocketServer({ noServer: true, maxPayload: maxBodyBytes + 2 * 1024 * 1024 })
  const wssClient = new WebSocketServer({ noServer: true, maxPayload: maxBodyBytes })

  wssTunnel.on('connection', (ws) => {
    /** @type {any} */
    let activeTunnel = null

    const regTimer = setTimeout(() => {
      if (!activeTunnel) ws.close(4001, 'Registration timeout')
    }, 10_000)

    ws.on('pong', () => {
      if (activeTunnel) activeTunnel.lastSeen = Date.now()
    })

    ws.on('message', (raw, isBinary) => {
      if (isBinary) return
      let msg
      try {
        msg = JSON.parse(raw.toString('utf8'))
      } catch {
        return
      }
      if (!msg || typeof msg !== 'object') return

      if (!activeTunnel) {
        if (msg.type !== 'register') {
          ws.close(4002, 'Expected register frame')
          return
        }
        const deviceId = typeof msg.deviceId === 'string' ? msg.deviceId.trim() : ''
        const secret = typeof msg.secret === 'string' ? msg.secret.trim() : ''
        const deviceName = typeof msg.deviceName === 'string' && msg.deviceName.trim() ? msg.deviceName.trim().slice(0, 80) : deviceId
        const relaySecret = typeof msg.relaySecret === 'string' ? msg.relaySecret.trim() : ''

        if (!DEVICE_ID_RE.test(deviceId) || secret.length < 16) {
          ws.close(4002, 'Invalid deviceId or secret')
          return
        }
        if (authSecret && !safeEqual(relaySecret, authSecret)) {
          ws.close(4003, 'Invalid relay auth secret')
          return
        }
        const existing = tunnels.get(deviceId)
        if (existing) {
          if (!safeEqual(existing.secret, secret)) {
            ws.close(4003, 'Device ID secret mismatch')
            return
          }
          logger.info(`[weilai-relay] replacing stale tunnel for ${deviceId}`)
          const oldWs = existing.ws
          cleanupTunnel(existing, 'Replaced by newer desktop connection')
          try { oldWs.close(4000, 'Replaced') } catch {}
        }

        clearTimeout(regTimer)
        activeTunnel = {
          deviceId,
          secret,
          deviceName,
          ws,
          lastSeen: Date.now(),
          httpStreams: new Map(),
          wsStreams: new Map(),
          internalCalls: new Map(),
        }
        tunnels.set(deviceId, activeTunnel)
        sendTunnel(activeTunnel, { type: 'registered', deviceId, serverTime: Date.now() })
        logger.info(`[weilai-relay] desktop connected: ${deviceName} (${deviceId})`)
        return
      }

      activeTunnel.lastSeen = Date.now()

      switch (msg.type) {
        case 'ping':
          sendTunnel(activeTunnel, { type: 'pong', t: msg.t ?? Date.now() })
          break

        case 'update_meta':
          if (typeof msg.deviceName === 'string' && msg.deviceName.trim()) {
            activeTunnel.deviceName = msg.deviceName.trim().slice(0, 80)
          }
          break

        case 'internal_res': {
          const pending = activeTunnel.internalCalls.get(msg.id)
          if (!pending) break
          clearTimeout(pending.timer)
          activeTunnel.internalCalls.delete(msg.id)
          if (msg.error) pending.reject(new Error(String(msg.error)))
          else pending.resolve(msg.result)
          break
        }

        case 'res_head': {
          const stream = activeTunnel.httpStreams.get(msg.id)
          if (!stream || stream.res.headersSent || stream.res.destroyed) break
          const status = Number.isInteger(msg.status) && msg.status >= 100 && msg.status <= 599 ? msg.status : 502
          const outHeaders = {}
          if (msg.headers && typeof msg.headers === 'object') {
            for (const [k, v] of Object.entries(msg.headers)) {
              const lower = k.toLowerCase()
              if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'set-cookie') continue
              if (v !== undefined) outHeaders[lower] = v
            }
          }
          stream.res.writeHead(status, outHeaders)
          break
        }

        case 'res_chunk': {
          const stream = activeTunnel.httpStreams.get(msg.id)
          if (!stream || stream.res.destroyed || stream.res.writableEnded) break
          if (typeof msg.data === 'string' && msg.data.length > 0) {
            stream.res.write(Buffer.from(msg.data, 'base64'))
          }
          break
        }

        case 'res_end': {
          const stream = activeTunnel.httpStreams.get(msg.id)
          if (!stream) break
          activeTunnel.httpStreams.delete(msg.id)
          if (!stream.res.headersSent) {
            sendJson(stream.res, 502, { code: 'EMPTY_RESPONSE', message: 'Empty desktop response' })
          } else if (!stream.res.writableEnded) {
            stream.res.end()
          }
          break
        }

        case 'res_error': {
          const stream = activeTunnel.httpStreams.get(msg.id)
          if (!stream) break
          activeTunnel.httpStreams.delete(msg.id)
          const status = Number.isInteger(msg.status) ? msg.status : 502
          if (!stream.res.headersSent) {
            sendJson(stream.res, status, { code: msg.code ?? 'REMOTE_ERROR', message: msg.message ?? 'Desktop error' })
          } else if (!stream.res.writableEnded) {
            stream.res.end()
          }
          break
        }

        case 'ws_opened': {
          const wsStream = activeTunnel.wsStreams.get(msg.id)
          if (!wsStream) break
          wsStream.opened = true
          for (const queued of wsStream.queue) {
            sendTunnel(activeTunnel, {
              type: 'ws_frame',
              id: msg.id,
              binary: queued.binary,
              data: queued.data,
            })
          }
          wsStream.queue.length = 0
          break
        }

        case 'ws_frame': {
          const wsStream = activeTunnel.wsStreams.get(msg.id)
          if (!wsStream || wsStream.clientWs.readyState !== WebSocket.OPEN) break
          if (msg.binary) {
            wsStream.clientWs.send(Buffer.from(String(msg.data ?? ''), 'base64'), { binary: true })
          } else {
            wsStream.clientWs.send(String(msg.data ?? ''), { binary: false })
          }
          break
        }

        case 'ws_close': {
          const wsStream = activeTunnel.wsStreams.get(msg.id)
          if (!wsStream) break
          activeTunnel.wsStreams.delete(msg.id)
          const code = Number.isInteger(msg.code) && msg.code >= 1000 && msg.code <= 4999 ? msg.code : 1000
          const reason = typeof msg.reason === 'string' ? msg.reason.slice(0, 120) : ''
          if (wsStream.clientWs.readyState === WebSocket.OPEN || wsStream.clientWs.readyState === WebSocket.CONNECTING) {
            wsStream.clientWs.close(code, reason)
          }
          break
        }

        default:
          break
      }
    })

    ws.on('close', () => {
      clearTimeout(regTimer)
      if (activeTunnel) {
        logger.info(`[weilai-relay] desktop disconnected: ${activeTunnel.deviceName} (${activeTunnel.deviceId})`)
        cleanupTunnel(activeTunnel, 'Desktop disconnected')
      }
    })

    ws.on('error', () => {
      clearTimeout(regTimer)
      if (activeTunnel) cleanupTunnel(activeTunnel, 'Desktop tunnel error')
    })
  })

  const heartbeat = setInterval(() => {
    const now = Date.now()
    for (const tunnel of tunnels.values()) {
      if (now - tunnel.lastSeen > HEARTBEAT_TIMEOUT_MS) {
        logger.warn(`[weilai-relay] desktop heartbeat timeout: ${tunnel.deviceId}`)
        try { tunnel.ws.terminate() } catch {}
        cleanupTunnel(tunnel, 'Heartbeat timeout')
        continue
      }
      if (tunnel.ws.readyState === WebSocket.OPEN) {
        try { tunnel.ws.ping() } catch {}
      }
    }
  }, HEARTBEAT_INTERVAL_MS)
  heartbeat.unref?.()

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://relay.local')
    const cors = corsHeaders(req)

    if (req.method === 'OPTIONS' && (url.pathname.startsWith('/api/') || url.pathname === '/health')) {
      res.writeHead(204, cors)
      res.end()
      return
    }

    if (url.pathname === '/health' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        service: 'weilai-relay',
        version: 1,
        connectedDevices: tunnels.size,
      }, cors)
      return
    }

    const statusMatch = /^\/api\/devices\/([A-Za-z0-9_-]{8,64})\/status$/.exec(url.pathname)
    if (statusMatch && req.method === 'GET') {
      const deviceId = statusMatch[1]
      const tunnel = tunnels.get(deviceId)
      sendJson(res, 200, {
        ok: true,
        deviceId,
        online: Boolean(tunnel),
        ...(tunnel ? { deviceName: tunnel.deviceName } : {}),
      }, cors)
      return
    }

    if (url.pathname === '/api/pair' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req)
        const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : ''
        const code = typeof body.code === 'string' ? body.code.trim() : ''
        const mobileName = typeof body.mobileName === 'string' && body.mobileName.trim()
          ? body.mobileName.trim().slice(0, 64)
          : '未来Ai 手机端'
        if (!DEVICE_ID_RE.test(deviceId) || !code) {
          sendJson(res, 400, { ok: false, code: 'INVALID_INPUT', message: '缺少设备 ID 或配对码' }, cors)
          return
        }
        const tunnel = tunnels.get(deviceId)
        if (!tunnel) {
          sendJson(res, 503, { ok: false, code: 'DEVICE_OFFLINE', message: '电脑端当前未在线，请确认已开启远程控制' }, cors)
          return
        }
        const result = await invokeDesktopInternal(tunnel, 'pair', { code, mobileName, via: 'relay' })
        if (!result?.ok || !result.mobileToken) {
          sendJson(res, 401, { ok: false, code: result?.code ?? 'PAIR_FAILED', message: result?.message ?? '配对码无效或已过期' }, cors)
          return
        }
        const secure = isSecureRequest(req, trustProxy)
        sendJson(res, 200, {
          ok: true,
          deviceId,
          deviceName: result.deviceName ?? tunnel.deviceName,
          mobileId: result.mobileId,
          mobileToken: result.mobileToken,
        }, {
          ...cors,
          'set-cookie': buildSessionCookie(deviceId, result.mobileToken, secure),
        })
      } catch (err) {
        sendJson(res, 500, { ok: false, code: 'PAIR_ERROR', message: err instanceof Error ? err.message : '配对失败' }, cors)
      }
      return
    }

    if (url.pathname === '/__pair' && req.method === 'GET') {
      const deviceId = (url.searchParams.get('device') ?? '').trim()
      const code = (url.searchParams.get('code') ?? '').trim()
      const mobileName = (url.searchParams.get('name') ?? '手机浏览器').trim().slice(0, 64)
      if (!DEVICE_ID_RE.test(deviceId) || !code) {
        sendJson(res, 400, { ok: false, code: 'INVALID_PAIR_URL', message: '无效的配对链接' })
        return
      }
      const tunnel = tunnels.get(deviceId)
      if (!tunnel) {
        res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(offlineHtml(deviceId))
        return
      }
      try {
        const result = await invokeDesktopInternal(tunnel, 'pair', { code, mobileName, via: 'relay' })
        if (!result?.ok || !result.mobileToken) {
          sendJson(res, 401, { ok: false, code: result?.code ?? 'PAIR_FAILED', message: result?.message ?? '配对码无效或已过期' })
          return
        }
        const secure = isSecureRequest(req, trustProxy)
        res.writeHead(302, {
          'set-cookie': buildSessionCookie(deviceId, result.mobileToken, secure),
          'location': '/',
          'cache-control': 'no-store',
        })
        res.end()
      } catch (err) {
        sendJson(res, 502, { ok: false, code: 'PAIR_ERROR', message: err instanceof Error ? err.message : '配对失败' })
      }
      return
    }

    if (url.pathname === '/__session' && req.method === 'GET') {
      const deviceId = (url.searchParams.get('device') ?? '').trim()
      const token = (url.searchParams.get('token') ?? '').trim()
      if (!DEVICE_ID_RE.test(deviceId) || !MOBILE_TOKEN_RE.test(token)) {
        sendJson(res, 400, { ok: false, code: 'INVALID_SESSION', message: '无效的连接凭证' })
        return
      }
      const tunnel = tunnels.get(deviceId)
      if (!tunnel) {
        res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(offlineHtml(deviceId))
        return
      }
      try {
        const check = await invokeDesktopInternal(tunnel, 'verify', { mobileToken: token })
        if (!check?.ok) {
          sendJson(res, 401, { ok: false, code: 'REVOKED', message: '此手机的远程授权已被电脑端撤销，请重新扫码配对。' })
          return
        }
        const secure = isSecureRequest(req, trustProxy)
        res.writeHead(302, {
          'set-cookie': buildSessionCookie(deviceId, token, secure),
          'location': '/',
          'cache-control': 'no-store',
        })
        res.end()
      } catch (err) {
        sendJson(res, 502, { ok: false, code: 'VERIFY_ERROR', message: err instanceof Error ? err.message : '连接校验失败' })
      }
      return
    }

    // Standard proxied request via session cookie/header
    const session = extractSession(req, url)
    if (!session) {
      if (url.pathname === '/' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(landingHtml(tunnels.size))
        return
      }
      sendJson(res, 401, { ok: false, code: 'SESSION_REQUIRED', message: '请先通过配对二维码连接电脑端。' })
      return
    }

    const tunnel = tunnels.get(session.deviceId)
    if (!tunnel) {
      const acceptsHtml = String(req.headers.accept ?? '').includes('text/html')
      if (acceptsHtml && req.method === 'GET') {
        res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(offlineHtml(session.deviceId))
      } else {
        sendJson(res, 503, { ok: false, code: 'DEVICE_OFFLINE', message: '电脑端当前未在线' })
      }
      return
    }

    const streamId = makeId('http')
    const forwardedHeaders = {}
    for (const [key, value] of Object.entries(req.headers)) {
      const lower = key.toLowerCase()
      if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'x-weilai-relay-session' || lower === 'x-weilai-mobile-token') continue
      if (lower === 'cookie') {
        const cleaned = stripRelayCookie(Array.isArray(value) ? value.join('; ') : value)
        if (cleaned) forwardedHeaders.cookie = cleaned
        continue
      }
      if (value !== undefined) forwardedHeaders[lower] = value
    }

    tunnel.httpStreams.set(streamId, { res })

    const cleanupReq = () => {
      if (tunnel.httpStreams.delete(streamId)) {
        sendTunnel(tunnel, { type: 'req_abort', id: streamId })
      }
    }
    res.on('close', () => {
      if (!res.writableEnded) cleanupReq()
    })

    const sent = sendTunnel(tunnel, {
      type: 'req_start',
      id: streamId,
      method: req.method ?? 'GET',
      url: req.url ?? '/',
      headers: forwardedHeaders,
      mobileToken: session.mobileToken,
    })
    if (!sent) {
      tunnel.httpStreams.delete(streamId)
      sendJson(res, 503, { code: 'DEVICE_OFFLINE', message: '电脑端连接已断开' })
      return
    }

    let bodyBytes = 0
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      bodyBytes += buf.length
      if (bodyBytes > maxBodyBytes) {
        req.destroy()
        cleanupReq()
        if (!res.headersSent) sendJson(res, 413, { code: 'BODY_TOO_LARGE', message: '请求体超出限制' })
        return
      }
      sendTunnel(tunnel, { type: 'req_chunk', id: streamId, data: buf.toString('base64') })
    })
    req.on('end', () => {
      sendTunnel(tunnel, { type: 'req_end', id: streamId })
    })
    req.on('error', () => {
      cleanupReq()
    })
  })

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://relay.local')
    if (url.pathname === '/tunnel/connect') {
      wssTunnel.handleUpgrade(req, socket, head, (ws) => {
        wssTunnel.emit('connection', ws, req)
      })
      return
    }

    const session = extractSession(req, url)
    if (!session) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      return
    }
    const tunnel = tunnels.get(session.deviceId)
    if (!tunnel) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
      return
    }

    wssClient.handleUpgrade(req, socket, head, (clientWs) => {
      const wsId = makeId('ws')
      const wsStream = { clientWs, opened: false, queue: [] }
      tunnel.wsStreams.set(wsId, wsStream)

      const protocolHeader = req.headers['sec-websocket-protocol']
      const protocols = typeof protocolHeader === 'string'
        ? protocolHeader.split(',').map(p => p.trim()).filter(Boolean)
        : []

      const ok = sendTunnel(tunnel, {
        type: 'ws_open',
        id: wsId,
        url: req.url ?? '/',
        protocols,
        mobileToken: session.mobileToken,
      })
      if (!ok) {
        tunnel.wsStreams.delete(wsId)
        clientWs.close(1011, 'Device offline')
        return
      }

      clientWs.on('message', (data, isBinary) => {
        const encoded = isBinary
          ? (Buffer.isBuffer(data) ? data : Buffer.from(data)).toString('base64')
          : data.toString('utf8')
        if (!wsStream.opened) {
          wsStream.queue.push({ binary: isBinary, data: encoded })
          return
        }
        sendTunnel(tunnel, { type: 'ws_frame', id: wsId, binary: isBinary, data: encoded })
      })

      clientWs.on('close', (code, reason) => {
        if (tunnel.wsStreams.delete(wsId)) {
          sendTunnel(tunnel, { type: 'ws_close', id: wsId, code, reason: reason.toString('utf8') })
        }
      })

      clientWs.on('error', () => {
        if (tunnel.wsStreams.delete(wsId)) {
          sendTunnel(tunnel, { type: 'ws_close', id: wsId, code: 1011, reason: 'Client socket error' })
        }
      })
    })
  })

  return {
    server,
    tunnels,
    close() {
      clearInterval(heartbeat)
      for (const tunnel of [...tunnels.values()]) {
        cleanupTunnel(tunnel, 'Relay shutting down')
        try { tunnel.ws.close(1001, 'Server shutting down') } catch {}
      }
      wssTunnel.close()
      wssClient.close()
      return new Promise((resolve) => {
        server.close(() => resolve())
      })
    },
  }
}

const isMain = process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url
if (isMain) {
  const port = Number.parseInt(process.env.PORT ?? '8787', 10)
  const host = process.env.HOST ?? '0.0.0.0'
  const authSecret = process.env.RELAY_AUTH_SECRET ?? ''
  const relay = createRelayServer({ authSecret })
  relay.server.listen(port, host, () => {
    console.log(`[weilai-relay] listening on http://${host}:${port}`)
  })
  const shutdown = () => {
    void relay.close().then(() => process.exit(0))
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
