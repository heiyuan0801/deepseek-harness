/**
 * Dual-transport (LAN-first + Cloud Relay fallback) connection manager for 未来Ai Mobile.
 */

export interface SavedDesktopHost {
  deviceId: string
  deviceName: string
  mobileId: string
  mobileToken: string
  relayUrl?: string
  lanUrls: string[]
  pairedAt: string
  lastConnectedAt?: string
}

export interface PairingInput {
  deviceId?: string
  deviceName?: string
  code: string
  relayUrl?: string
  lanUrls: string[]
}

export interface HostProbeResult {
  online: boolean
  via?: 'lan' | 'relay'
  activeBaseUrl?: string
  deviceName?: string
}

const HOSTS_STORAGE_KEY = 'weilai.mobile.hosts.v1'
const SETTINGS_STORAGE_KEY = 'weilai.mobile.settings.v1'

export interface MobileSettings {
  defaultRelayUrl: string
  mobileName: string
}

export function loadMobileSettings(): MobileSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<MobileSettings>
      return {
        defaultRelayUrl: typeof parsed.defaultRelayUrl === 'string' ? parsed.defaultRelayUrl : '',
        mobileName: typeof parsed.mobileName === 'string' && parsed.mobileName.trim() ? parsed.mobileName : guessMobileName(),
      }
    }
  } catch { /* ignore */ }
  return { defaultRelayUrl: '', mobileName: guessMobileName() }
}

export function saveMobileSettings(settings: MobileSettings): void {
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings))
}

function guessMobileName(): string {
  const ua = navigator.userAgent
  if (/iPhone/i.test(ua)) return 'iPhone · 未来Ai'
  if (/iPad/i.test(ua)) return 'iPad · 未来Ai'
  if (/Android/i.test(ua)) return 'Android · 未来Ai'
  return '未来Ai 手机端'
}

export function loadSavedHosts(): SavedDesktopHost[] {
  try {
    const raw = localStorage.getItem(HOSTS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is SavedDesktopHost => (
      typeof item === 'object'
      && item !== null
      && typeof item.deviceId === 'string'
      && typeof item.mobileToken === 'string'
    ))
  } catch {
    return []
  }
}

export function saveHosts(hosts: SavedDesktopHost[]): void {
  localStorage.setItem(HOSTS_STORAGE_KEY, JSON.stringify(hosts))
}

export function normalizeBaseUrl(raw?: string): string {
  const trimmed = raw?.trim() ?? ''
  if (!trimmed) return ''
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  const url = new URL(withScheme)
  return url.origin + url.pathname.replace(/\/+$/, '')
}

/**
 * Parse either the JSON QR code payload or a direct `/__pair` URL copied from Desktop.
 */
export function parsePairingInput(raw: string): PairingInput | null {
  const text = raw.trim()
  if (!text) return null

  if (text.startsWith('{')) {
    try {
      const data = JSON.parse(text) as Record<string, unknown>
      const code = typeof data.code === 'string' ? data.code.trim() : ''
      if (!code) return null
      const lanUrls = Array.isArray(data.lanUrls)
        ? data.lanUrls.filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u))
        : []
      const relayUrl = typeof data.relayUrl === 'string' && data.relayUrl.trim()
        ? normalizeBaseUrl(data.relayUrl)
        : undefined
      return {
        deviceId: typeof data.deviceId === 'string' ? data.deviceId.trim() : undefined,
        deviceName: typeof data.deviceName === 'string' ? data.deviceName.trim() : undefined,
        code,
        relayUrl,
        lanUrls,
      }
    } catch {
      return null
    }
  }

  try {
    const url = new URL(text)
    const code = url.searchParams.get('code')?.trim() ?? ''
    if (!code) return null
    const deviceId = url.searchParams.get('device')?.trim() || undefined
    const base = url.origin
    if (deviceId) {
      return { deviceId, code, relayUrl: base, lanUrls: [] }
    }
    return { code, lanUrls: [base] }
  } catch {
    return null
  }
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => { controller.abort() }, timeoutMs)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    window.clearTimeout(timer)
  }
}

/**
 * Pair with a desktop host. Tries same-Wi-Fi LAN endpoints first for low latency,
 * then falls back seamlessly to the configured cloud relay server.
 */
export async function pairDesktopHost(input: PairingInput, mobileName: string): Promise<SavedDesktopHost> {
  const errors: string[] = []

  // 1) Try LAN direct pairing first
  for (const lanBase of input.lanUrls) {
    try {
      const res = await fetchWithTimeout(`${lanBase.replace(/\/+$/, '')}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: input.code, mobileName }),
      }, 1500)
      const data = await res.json().catch(() => null) as Record<string, unknown> | null
      if (res.ok && data?.ok && typeof data.mobileToken === 'string' && typeof data.deviceId === 'string') {
        return {
          deviceId: data.deviceId,
          deviceName: typeof data.deviceName === 'string' ? data.deviceName : (input.deviceName || '未来Ai 电脑端'),
          mobileId: typeof data.mobileId === 'string' ? data.mobileId : '',
          mobileToken: data.mobileToken,
          relayUrl: input.relayUrl,
          lanUrls: input.lanUrls,
          pairedAt: new Date().toISOString(),
        }
      }
      if (res.status === 401) {
        throw new Error(typeof data?.message === 'string' ? data.message : '配对码无效或已过期')
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('配对码')) throw err
      errors.push(err instanceof Error ? err.message : 'LAN unreachable')
    }
  }

  // 2) Fallback to Cloud Relay server pairing
  if (input.relayUrl && input.deviceId) {
    const relayBase = normalizeBaseUrl(input.relayUrl)
    const res = await fetchWithTimeout(`${relayBase}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: input.deviceId, code: input.code, mobileName }),
    }, 8000)
    const data = await res.json().catch(() => null) as Record<string, unknown> | null
    if (res.ok && data?.ok && typeof data.mobileToken === 'string') {
      return {
        deviceId: input.deviceId,
        deviceName: typeof data.deviceName === 'string' ? data.deviceName : (input.deviceName || '未来Ai 电脑端'),
        mobileId: typeof data.mobileId === 'string' ? data.mobileId : '',
        mobileToken: data.mobileToken,
        relayUrl: relayBase,
        lanUrls: input.lanUrls,
        pairedAt: new Date().toISOString(),
      }
    }
    throw new Error(typeof data?.message === 'string' ? data.message : `中转配对失败 (HTTP ${String(res.status)})`)
  }

  throw new Error(errors.length > 0 ? '局域网连接超时，且未配置可用的中转服务器地址。' : '请提供有效的局域网地址或中转服务器地址与设备 ID。')
}

/**
 * Probe whether a saved desktop host is reachable via LAN (preferred) or Cloud Relay.
 */
export async function probeDesktopHost(host: SavedDesktopHost): Promise<HostProbeResult> {
  // Fast LAN check first (<= 900ms)
  for (const lanBase of host.lanUrls) {
    try {
      const base = lanBase.replace(/\/+$/, '')
      const res = await fetchWithTimeout(`${base}/__weilai_remote__/ping`, { method: 'GET' }, 900)
      if (!res.ok) continue
      const data = await res.json().catch(() => null) as Record<string, unknown> | null
      if (data?.ok && data.deviceId === host.deviceId) {
        return {
          online: true,
          via: 'lan',
          activeBaseUrl: base,
          deviceName: typeof data.deviceName === 'string' ? data.deviceName : host.deviceName,
        }
      }
    } catch { /* try next LAN url */ }
  }

  // Fallback to Cloud Relay device status API
  if (host.relayUrl) {
    try {
      const base = normalizeBaseUrl(host.relayUrl)
      const res = await fetchWithTimeout(`${base}/api/devices/${encodeURIComponent(host.deviceId)}/status`, { method: 'GET' }, 3000)
      if (res.ok) {
        const data = await res.json().catch(() => null) as Record<string, unknown> | null
        if (data?.online) {
          return {
            online: true,
            via: 'relay',
            activeBaseUrl: base,
            deviceName: typeof data.deviceName === 'string' ? data.deviceName : host.deviceName,
          }
        }
      }
    } catch { /* relay unreachable */ }
  }

  return { online: false }
}

/**
 * Build the authenticated session entry URL and navigate the top-level WebView into
 * the desktop host's live 未来Ai workspace. Top-level navigation ensures SameSite=Lax
 * HttpOnly cookies and WebSocket `/api/remote.mux` work reliably on both iOS WKWebView and Android.
 */
export function buildSessionLaunchUrl(host: SavedDesktopHost, probe: HostProbeResult): string | null {
  if (probe.via === 'lan' && probe.activeBaseUrl) {
    return `${probe.activeBaseUrl}/__session?token=${encodeURIComponent(host.mobileToken)}`
  }
  if (probe.via === 'relay' && probe.activeBaseUrl) {
    return `${probe.activeBaseUrl}/__session?device=${encodeURIComponent(host.deviceId)}&token=${encodeURIComponent(host.mobileToken)}`
  }
  if (host.relayUrl) {
    const base = normalizeBaseUrl(host.relayUrl)
    return `${base}/__session?device=${encodeURIComponent(host.deviceId)}&token=${encodeURIComponent(host.mobileToken)}`
  }
  if (host.lanUrls[0]) {
    return `${host.lanUrls[0].replace(/\/+$/, '')}/__session?token=${encodeURIComponent(host.mobileToken)}`
  }
  return null
}

export function launchDesktopSession(url: string): void {
  // Marker preserved across top-level navigation so the remote UI can offer a quick "Back to computers" chip.
  window.name = 'weilai-mobile-app'
  window.location.assign(url)
}
