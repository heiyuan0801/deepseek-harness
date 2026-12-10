/**
 * Minimal zero-dependency RFC 6455 client WebSocket over `node:http` Upgrade.
 * Needed so the desktop tunnel proxy can open local WebSockets to 127.0.0.1
 * with custom Cookie, Host, and Origin headers for DSH's `/api/remote.mux`.
 */
import { createHash, randomBytes } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { Duplex } from 'node:stream'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_FRAME_BYTES = 32 * 1024 * 1024

/** Active local WebSocket bridge handle. */
export interface LocalWebSocketHandle {
  send(data: string | Buffer, binary?: boolean): void
  close(code?: number, reason?: string): void
}

/** Options for opening a local upgraded WebSocket with custom HTTP headers. */
export interface OpenLocalWebSocketOptions {
  protocol: 'http:' | 'https:'
  host: string
  port: number
  path: string
  headers: Record<string, string>
  protocols?: readonly string[] | undefined
  onMessage: (data: Buffer, isBinary: boolean) => void
  onClose: (code: number, reason: string) => void
  onError: (error: Error) => void
}

/**
 * Encode one masked RFC 6455 client frame.
 * @param opcode - WebSocket opcode (1 text, 2 binary, 8 close, 9 ping, 10 pong).
 * @param payload - raw frame payload.
 * @returns masked wire bytes.
 */
export function encodeClientFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length
  const mask = randomBytes(4)
  let headerLen = 2
  if (len >= 126 && len <= 0xffff) headerLen += 2
  else if (len > 0xffff) headerLen += 8

  const out = Buffer.allocUnsafe(headerLen + 4 + len)
  out[0] = 0x80 | (opcode & 0x0f)
  let offset = 2
  if (len < 126) {
    out[1] = 0x80 | len
  } else if (len <= 0xffff) {
    out[1] = 0x80 | 126
    out.writeUInt16BE(len, 2)
    offset = 4
  } else {
    out[1] = 0x80 | 127
    out.writeBigUInt64BE(BigInt(len), 2)
    offset = 10
  }
  mask.copy(out, offset)
  offset += 4
  for (let i = 0; i < len; i++) {
    out[offset + i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0)
  }
  return out
}

/**
 * Compute expected Sec-WebSocket-Accept value per RFC 6455.
 * @param key - random base64 Sec-WebSocket-Key sent by client.
 * @returns base64 SHA-1 accept digest.
 */
export function computeWebSocketAccept(key: string): string {
  return createHash('sha1').update(key + WS_GUID).digest('base64')
}

/**
 * Open a local WebSocket connection using `node:http` Upgrade with full header control.
 * @param options - target host, headers, and frame callbacks.
 * @returns promise resolving once the 101 Switching Protocols handshake succeeds.
 */
export function openLocalWebSocket(options: OpenLocalWebSocketOptions): Promise<LocalWebSocketHandle> {
  return new Promise((resolve, reject) => {
    const key = randomBytes(16).toString('base64')
    const expectedAccept = computeWebSocketAccept(key)
    const reqHeaders: Record<string, string> = {
      ...options.headers,
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-key': key,
      'sec-websocket-version': '13',
    }
    if (options.protocols && options.protocols.length > 0) {
      reqHeaders['sec-websocket-protocol'] = options.protocols.join(', ')
    }

    const reqFn = options.protocol === 'https:' ? httpsRequest : httpRequest
    const req = reqFn({
      hostname: options.host,
      port: options.port,
      path: options.path,
      method: 'GET',
      headers: reqHeaders,
    })

    let settled = false
    const failOpen = (err: Error): void => {
      if (settled) return
      settled = true
      reject(err)
    }

    req.on('error', (err) => {
      failOpen(err instanceof Error ? err : new Error(String(err)))
    })

    req.on('response', (res) => {
      res.resume()
      failOpen(new Error(`Local WebSocket upgrade rejected with HTTP ${String(res.statusCode ?? 0)}`))
    })

    req.on('upgrade', (res, socket: Duplex, head: Buffer) => {
      const accept = typeof res.headers['sec-websocket-accept'] === 'string' ? res.headers['sec-websocket-accept'].trim() : ''
      if (accept !== expectedAccept) {
        socket.destroy()
        failOpen(new Error('Invalid Sec-WebSocket-Accept header from local host'))
        return
      }

      let closed = false
      let buf: Buffer = Buffer.alloc(0)
      let fragOpcode: number | undefined
      const fragChunks: Buffer[] = []
      let fragBytes = 0

      const emitClose = (code: number, reason: string): void => {
        if (closed) return
        closed = true
        options.onClose(code, reason)
      }

      const sendFrame = (opcode: number, payload: Buffer): void => {
        if (closed || socket.destroyed) return
        socket.write(encodeClientFrame(opcode, payload))
      }

      const processBuffer = (): void => {
        while (buf.length >= 2) {
          const b0 = buf[0] ?? 0
          const b1 = buf[1] ?? 0
          const fin = (b0 & 0x80) !== 0
          const opcode = b0 & 0x0f
          const masked = (b1 & 0x80) !== 0
          let payloadLen = b1 & 0x7f
          let offset = 2

          if (payloadLen === 126) {
            if (buf.length < 4) return
            payloadLen = buf.readUInt16BE(2)
            offset = 4
          } else if (payloadLen === 127) {
            if (buf.length < 10) return
            const bigLen = buf.readBigUInt64BE(2)
            if (bigLen > BigInt(MAX_FRAME_BYTES)) {
              socket.destroy()
              emitClose(1009, 'Frame too large')
              return
            }
            payloadLen = Number(bigLen)
            offset = 10
          }

          if (payloadLen > MAX_FRAME_BYTES) {
            socket.destroy()
            emitClose(1009, 'Frame too large')
            return
          }

          const maskLen = masked ? 4 : 0
          const totalLen = offset + maskLen + payloadLen
          if (buf.length < totalLen) return

          const payload = Buffer.allocUnsafe(payloadLen)
          if (masked) {
            const maskKey = buf.subarray(offset, offset + 4)
            const raw = buf.subarray(offset + 4, totalLen)
            for (let i = 0; i < payloadLen; i++) {
              payload[i] = (raw[i] ?? 0) ^ (maskKey[i & 3] ?? 0)
            }
          } else {
            buf.copy(payload, 0, offset, totalLen)
          }
          buf = buf.subarray(totalLen)

          if (opcode === 0x09) {
            sendFrame(0x0a, payload)
          } else if (opcode === 0x0a) {
            // Pong ignored
          } else if (opcode === 0x08) {
            const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000
            const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : ''
            if (!closed && !socket.destroyed) {
              sendFrame(0x08, payload.subarray(0, Math.min(payload.length, 125)))
            }
            socket.end()
            emitClose(code, reason)
            return
          } else if (opcode === 0x01 || opcode === 0x02) {
            if (fin && fragOpcode === undefined) {
              options.onMessage(payload, opcode === 0x02)
            } else {
              fragOpcode = opcode
              fragChunks.length = 0
              fragChunks.push(payload)
              fragBytes = payload.length
              if (fin) {
                const full = Buffer.concat(fragChunks, fragBytes)
                fragChunks.length = 0
                fragBytes = 0
                const finalOp = fragOpcode
                fragOpcode = undefined
                options.onMessage(full, finalOp === 0x02)
              }
            }
          } else if (opcode === 0x00 && fragOpcode !== undefined) {
            fragBytes += payload.length
            if (fragBytes > MAX_FRAME_BYTES) {
              socket.destroy()
              emitClose(1009, 'Message too large')
              return
            }
            fragChunks.push(payload)
            if (fin) {
              const full = Buffer.concat(fragChunks, fragBytes)
              const finalOp = fragOpcode
              fragChunks.length = 0
              fragBytes = 0
              fragOpcode = undefined
              options.onMessage(full, finalOp === 0x02)
            }
          }
        }
      }

      socket.on('data', (chunk: Buffer) => {
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk])
        processBuffer()
      })
      socket.on('close', () => { emitClose(1006, '') })
      socket.on('error', (err) => {
        options.onError(err instanceof Error ? err : new Error(String(err)))
        emitClose(1006, '')
      })

      const handle: LocalWebSocketHandle = {
        send(data, binary = false) {
          const payload = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
          sendFrame(binary ? 0x02 : 0x01, payload)
        },
        close(code = 1000, reason = '') {
          if (closed) return
          const reasonBuf = Buffer.from(reason, 'utf8').subarray(0, 123)
          const payload = Buffer.allocUnsafe(2 + reasonBuf.length)
          payload.writeUInt16BE(code, 0)
          reasonBuf.copy(payload, 2)
          sendFrame(0x08, payload)
          socket.end()
          emitClose(code, reason)
        },
      }

      settled = true
      resolve(handle)
      if (head.length > 0) {
        buf = head
        processBuffer()
      }
    })

    req.end()
  })
}
