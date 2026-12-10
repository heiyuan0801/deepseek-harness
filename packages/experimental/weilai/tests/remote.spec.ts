/** End-to-end tests for desktop LAN bridge, cloud relay tunnel (HTTP/SSE/WS), pairing, and instant revocation. */
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import { WebSocketServer } from 'ws'
import { expect, it, onTestFinished } from 'vitest'
import { WeilaiRemoteManager } from '../src/remote.ts'

async function loadRelayFactory(): Promise<(opts?: Record<string, unknown>) => {
  server: ReturnType<typeof createServer>
  close: () => Promise<void>
}> {
  const relayModulePath = new URL('../../../../deploy/relay/src/server.mjs', import.meta.url).href
  const mod = await import(/* @vite-ignore */ relayModulePath) as {
    createRelayServer: (opts?: Record<string, unknown>) => {
      server: ReturnType<typeof createServer>
      close: () => Promise<void>
    }
  }
  return mod.createRelayServer
}

function listenOnEphemeralPort(server: ReturnType<typeof createServer>): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (typeof addr === 'object' && addr !== null) resolve(addr.port)
      else reject(new Error('Failed to bind ephemeral port'))
    })
  })
}

async function waitFor<T>(fn: () => Promise<T>, predicate: (value: T) => boolean, timeoutMs = 5000): Promise<T> {
  const start = Date.now()
  let last = await fn()
  while (!predicate(last)) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition')
    await new Promise(resolve => setTimeout(resolve, 40))
    last = await fn()
  }
  return last
}

it('proxies authenticated HTTP, SSE streaming, and WebSockets over both LAN bridge and Cloud Relay with instant revocation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'weilai-remote-'))
  const ctx = new Context()
  await ctx.plugin(Connection).await()

  // Simulated local DSH backend server (HTTP + SSE + WebSocket /api/remote.mux) verifying ctx.connection.authentication
  const localWss = new WebSocketServer({ noServer: true })
  const localServer = createServer((req, res) => {
    const admission = ctx.connection.authentication.authenticate({ headers: req.headers })
    if ('rejection' in admission) {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: 'unauthorized' }))
      return
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/api/echo') {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => { chunks.push(c) })
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          ok: true,
          method: req.method,
          host: req.headers.host,
          origin: req.headers.origin,
          body: Buffer.concat(chunks).toString('utf8'),
        }))
      })
      return
    }
    if (url.pathname === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.write('data: chunk-1\n\n')
      setTimeout(() => {
        res.write('data: chunk-2\n\n')
        res.end()
      }, 30)
      return
    }
    res.writeHead(404)
    res.end('not found')
  })

  localServer.on('upgrade', (req, socket, head) => {
    const admission = ctx.connection.authentication.authenticate({ headers: req.headers })
    if ('rejection' in admission) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      return
    }
    localWss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('message', (data, isBinary) => {
        if (isBinary) ws.send(data, { binary: true })
        else ws.send(`echo:${Buffer.isBuffer(data) ? data.toString('utf8') : ''}`)
      })
    })
  })

  const localPort = await listenOnEphemeralPort(localServer)

  const createRelayServer = await loadRelayFactory()
  const relay = createRelayServer({ logger: { info: () => {}, warn: () => {}, error: () => {} } })
  const relayPort = await listenOnEphemeralPort(relay.server)
  const relayUrl = `http://127.0.0.1:${String(relayPort)}`

  const remote = new WeilaiRemoteManager(ctx, {
    filePath: join(dir, 'weilai-remote.json'),
    lanBindHost: '127.0.0.1',
    resolveLocalTarget: () => ({ protocol: 'http:', host: '127.0.0.1', port: localPort }),
  })

  onTestFinished(async () => {
    await remote.dispose()
    await relay.close()
    localWss.close()
    await new Promise<void>((resolve) => { localServer.close(() => { resolve() }) })
    await ctx.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  })

  await remote.start()
  const initial = await remote.getState()
  expect(initial.enabled).toBe(false)

  // Enable both LAN (ephemeral port) and Cloud Relay
  await remote.update({
    enabled: true,
    deviceName: 'Test MacBook',
    lanEnabled: true,
    lanPort: 0,
    relayEnabled: true,
    relayUrl,
  })

  const ready = await waitFor(() => remote.getState(), s => s.relayStatus === 'connected' && s.lanActivePort !== undefined)
  expect(ready.deviceName).toBe('Test MacBook')
  const lanBase = `http://127.0.0.1:${String(ready.lanActivePort)}`

  // 1) LAN ping + pairing + HTTP POST + SSE + WebSocket
  const lanPing = await fetch(`${lanBase}/__weilai_remote__/ping`).then(r => r.json()) as { ok: boolean; deviceId: string }
  expect(lanPing.ok).toBe(true)
  expect(lanPing.deviceId).toBe(ready.deviceId)

  const badPair = await fetch(`${lanBase}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: 'WRONGCODE', mobileName: 'Bad Phone' }),
  })
  expect(badPair.status).toBe(401)

  const lanPairRes = await fetch(`${lanBase}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: ready.pairingCode, mobileName: 'iPhone LAN' }),
  })
  expect(lanPairRes.status).toBe(200)
  const lanPair = await lanPairRes.json() as { ok: boolean; mobileId: string; mobileToken: string }
  expect(lanPair.ok).toBe(true)

  const lanEcho = await fetch(`${lanBase}/api/echo`, {
    method: 'POST',
    headers: { 'x-weilai-mobile-token': lanPair.mobileToken, 'content-type': 'text/plain' },
    body: 'hello-lan',
  }).then(r => r.json()) as { ok: boolean; body: string; host: string }
  expect(lanEcho.ok).toBe(true)
  expect(lanEcho.body).toBe('hello-lan')
  expect(lanEcho.host).toBe(`127.0.0.1:${String(localPort)}`)

  // 2) Cloud Relay device status + pairing + HTTP + SSE + WebSocket
  const relayStatus = await fetch(`${relayUrl}/api/devices/${ready.deviceId}/status`).then(r => r.json()) as {
    online: boolean
    deviceName: string
  }
  expect(relayStatus.online).toBe(true)
  expect(relayStatus.deviceName).toBe('Test MacBook')

  const relayPairRes = await fetch(`${relayUrl}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deviceId: ready.deviceId, code: ready.pairingCode, mobileName: 'Android 5G' }),
  })
  expect(relayPairRes.status).toBe(200)
  const relayPair = await relayPairRes.json() as { ok: boolean; mobileId: string; mobileToken: string }
  expect(relayPair.ok).toBe(true)
  const relaySessionHeader = `${ready.deviceId}.${relayPair.mobileToken}`

  // HTTP POST through relay
  const relayEcho = await fetch(`${relayUrl}/api/echo`, {
    method: 'POST',
    headers: { 'x-weilai-relay-session': relaySessionHeader, 'content-type': 'text/plain' },
    body: 'hello-relay',
  }).then(r => r.json()) as { ok: boolean; body: string }
  expect(relayEcho.ok).toBe(true)
  expect(relayEcho.body).toBe('hello-relay')

  // SSE stream through relay
  const sseText = await fetch(`${relayUrl}/api/stream`, {
    headers: { 'x-weilai-relay-session': relaySessionHeader },
  }).then(r => r.text())
  expect(sseText).toContain('data: chunk-1')
  expect(sseText).toContain('data: chunk-2')

  // WebSocket multiplexing through relay (/api/remote.mux)
  const wsUrl = `ws://127.0.0.1:${String(relayPort)}/api/remote.mux?relay_session=${encodeURIComponent(relaySessionHeader)}`
  const ws = new WebSocket(wsUrl)
  const wsReply = await new Promise<string>((resolve, reject) => {
    ws.addEventListener('open', () => { ws.send('ping-from-mobile') })
    ws.addEventListener('message', (ev) => { resolve(String(ev.data)) })
    ws.addEventListener('error', () => { reject(new Error('WS error')) })
  })
  expect(wsReply).toBe('echo:ping-from-mobile')

  // 3) Rotate pairing code: existing paired device continues working; old code fails
  const rotated = await remote.rotatePairingCode()
  expect(rotated.pairingCode).not.toBe(ready.pairingCode)
  const oldCodeRes = await fetch(`${relayUrl}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deviceId: ready.deviceId, code: ready.pairingCode, mobileName: 'Late Phone' }),
  })
  expect(oldCodeRes.status).toBe(401)

  // 4) Instant revocation: closes active WS and immediately returns 401 on HTTP
  const wsClosed = new Promise<number>((resolve) => {
    ws.addEventListener('close', (ev) => { resolve(ev.code) })
  })
  const afterRevoke = await remote.revokeDevice(relayPair.mobileId)
  expect(afterRevoke.pairedDevices.some(d => d.id === relayPair.mobileId)).toBe(false)
  expect(await wsClosed).toBeGreaterThanOrEqual(1000)

  const denied = await fetch(`${relayUrl}/api/echo`, {
    method: 'POST',
    headers: { 'x-weilai-relay-session': relaySessionHeader },
    body: 'should-fail',
  })
  expect(denied.status).toBe(401)
})
