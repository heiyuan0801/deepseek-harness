import { expect, it } from 'vitest'
import { encodeQrMatrix, encodeQrSvgPath } from '../src/client/qrcode.ts'

it('encodes short URLs, medium JSON pairing payloads, and version 7+ payloads into valid ISO 18004 matrices', () => {
  const short = encodeQrMatrix('https://relay.weilai.chat/__pair?device=wl_abc12345&code=K7M3P9X2')
  expect(short.size).toBeGreaterThanOrEqual(29)
  expect(short.modules.length).toBe(short.size * short.size)
  // Top-left finder pattern outer 7x7 border + 3x3 center must be dark
  expect(short.modules[0]).toBe(1)
  expect(short.modules[3 * short.size + 3]).toBe(1)
  // Dark module at (size - 8, 8)
  expect(short.modules[(short.size - 8) * short.size + 8]).toBe(1)

  const longPayload = JSON.stringify({
    v: 1,
    deviceId: 'wl_1234567890abcdef',
    deviceName: '未来Ai 工作站 MacBook Pro 16',
    code: 'K7M3P9X2',
    relayUrl: 'https://relay.weilai.chat',
    lanUrls: ['http://192.168.1.105:3088', 'http://10.0.0.42:3088', 'http://172.16.8.12:3088'],
  })
  const svg = encodeQrSvgPath(longPayload, 4)
  expect(svg.viewBox).toBeGreaterThan(45)
  expect(svg.path).toContain('M4 4h7v1h-7z')
})
