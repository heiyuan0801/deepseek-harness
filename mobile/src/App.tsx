import { useCallback, useEffect, useState } from 'react'
import {
  buildSessionLaunchUrl,
  launchDesktopSession,
  loadMobileSettings,
  loadSavedHosts,
  normalizeBaseUrl,
  pairDesktopHost,
  parsePairingInput,
  probeDesktopHost,
  saveHosts,
  saveMobileSettings,
  type HostProbeResult,
  type MobileSettings,
  type SavedDesktopHost,
} from './connection'
import { isNativeMobile, scanPairingQrCode } from './scanner'

function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="m-bg" x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1E0775" />
          <stop offset="55%" stopColor="#0D0746" />
          <stop offset="100%" stopColor="#07052E" />
        </linearGradient>
        <linearGradient id="m-w" x1="10" y1="22" x2="54" y2="46" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#C084FC" />
          <stop offset="48%" stopColor="#60A5FA" />
          <stop offset="100%" stopColor="#22D3EE" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill="url(#m-bg)" />
      <path
        d="M10.5 23.5c3.2 0 5.4 3.4 7.8 9.2l4.2 10.6c1.5 3.7 4.7 3.7 6.3.1l3.2-7.1 3.2 7.1c1.6 3.6 4.8 3.6 6.3-.1l4.2-10.6c2.4-5.8 4.6-9.2 7.8-9.2"
        stroke="url(#m-w)"
        strokeWidth="5.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M32 10.5c.8 6.4 2.4 8.8 8.8 9.6-6.4.8-8 3.2-8.8 9.6-.8-6.4-2.4-8.8-8.8-9.6 6.4-.8 8-3.2 8.8-9.6Z"
        fill="#E0F2FE"
      />
    </svg>
  )
}

export function App() {
  const [hosts, setHosts] = useState<SavedDesktopHost[]>(() => loadSavedHosts())
  const [probes, setProbes] = useState<Record<string, HostProbeResult>>({})
  const [probing, setProbing] = useState(false)
  const [settings, setSettings] = useState<MobileSettings>(() => loadMobileSettings())

  const [pairModalOpen, setPairModalOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [pairMode, setPairMode] = useState<'paste' | 'manual'>('paste')
  const [pasteText, setPasteText] = useState('')
  const [manualRelay, setManualRelay] = useState(() => loadMobileSettings().defaultRelayUrl)
  const [manualDeviceId, setManualDeviceId] = useState('')
  const [manualCode, setManualCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()

  const refreshProbes = useCallback(async (targetHosts: SavedDesktopHost[]) => {
    if (targetHosts.length === 0) return
    setProbing(true)
    try {
      const entries = await Promise.all(
        targetHosts.map(async (host) => [host.deviceId, await probeDesktopHost(host)] as const),
      )
      setProbes(Object.fromEntries(entries))
    } finally {
      setProbing(false)
    }
  }, [])

  useEffect(() => {
    void refreshProbes(hosts)
  }, [hosts, refreshProbes])

  const upsertHost = useCallback((host: SavedDesktopHost) => {
    setHosts((prev) => {
      const next = [host, ...prev.filter(item => item.deviceId !== host.deviceId)]
      saveHosts(next)
      return next
    })
  }, [])

  const removeHost = useCallback((deviceId: string) => {
    setHosts((prev) => {
      const next = prev.filter(item => item.deviceId !== deviceId)
      saveHosts(next)
      return next
    })
  }, [])

  const completePairing = useCallback(async (rawInput: string) => {
    const parsed = parsePairingInput(rawInput)
    if (!parsed) {
      setError('未能识别配对内容，请扫描电脑端二维码或粘贴完整配对码 / 配对链接。')
      return
    }
    if (!parsed.relayUrl && settings.defaultRelayUrl) {
      parsed.relayUrl = normalizeBaseUrl(settings.defaultRelayUrl)
    }
    setBusy(true)
    setError(undefined)
    try {
      const paired = await pairDesktopHost(parsed, settings.mobileName)
      upsertHost(paired)
      setPairModalOpen(false)
      setPasteText('')
      setNotice(`已成功配对「${paired.deviceName}」`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '配对失败，请重试。')
    } finally {
      setBusy(false)
    }
  }, [settings.defaultRelayUrl, settings.mobileName, upsertHost])

  const handleScanQr = useCallback(async () => {
    setError(undefined)
    try {
      const scanned = await scanPairingQrCode()
      if (!scanned) return
      await completePairing(scanned)
    } catch (err) {
      setError(err instanceof Error ? err.message : '扫码失败')
      setPairModalOpen(true)
    }
  }, [completePairing])

  const handleManualPair = useCallback(async () => {
    const code = manualCode.trim()
    const deviceId = manualDeviceId.trim()
    const relayUrl = manualRelay.trim()
    if (!code || !deviceId || !relayUrl) {
      setError('请填写完整的中转服务器地址、本机设备 ID 与 8 位配对码。')
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      const paired = await pairDesktopHost({
        deviceId,
        code,
        relayUrl: normalizeBaseUrl(relayUrl),
        lanUrls: [],
      }, settings.mobileName)
      upsertHost(paired)
      setPairModalOpen(false)
      setManualCode('')
      setNotice(`已成功配对「${paired.deviceName}」`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '配对失败，请检查参数后重试。')
    } finally {
      setBusy(false)
    }
  }, [manualCode, manualDeviceId, manualRelay, settings.mobileName, upsertHost])

  const handleConnect = useCallback((host: SavedDesktopHost) => {
    const probe = probes[host.deviceId] ?? { online: false }
    const url = buildSessionLaunchUrl(host, probe)
    if (!url) {
      setError('该设备缺少可用连接地址，请重新扫码配对。')
      return
    }
    const updated: SavedDesktopHost = { ...host, lastConnectedAt: new Date().toISOString() }
    upsertHost(updated)
    launchDesktopSession(url)
  }, [probes, upsertHost])

  const handleSaveSettings = useCallback(() => {
    const normalized = settings.defaultRelayUrl.trim() ? normalizeBaseUrl(settings.defaultRelayUrl) : ''
    const next: MobileSettings = {
      defaultRelayUrl: normalized,
      mobileName: settings.mobileName.trim() || '未来Ai 手机端',
    }
    setSettings(next)
    setManualRelay(normalized)
    saveMobileSettings(next)
    setSettingsOpen(false)
    setNotice('手机端设置已保存')
  }, [settings])

  return (
    <div className="shell">
      <header className="header">
        <div className="brand">
          <BrandMark />
          <div>
            <h1>未来Ai</h1>
            <p>手机远程控制中心</p>
          </div>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="icon-btn"
            aria-label="刷新设备状态"
            disabled={probing}
            onClick={() => { void refreshProbes(hosts) }}
          >
            {probing ? '…' : '↻'}
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="设置"
            onClick={() => { setSettingsOpen(true) }}
          >
            ⚙
          </button>
        </div>
      </header>

      <main className="content">
        <section className="hero-actions">
          <button
            type="button"
            className="primary-cta"
            onClick={() => {
              if (isNativeMobile()) void handleScanQr()
              else setPairModalOpen(true)
            }}
          >
            <span className="cta-icon">⌖</span>
            <span>{isNativeMobile() ? '扫一扫连接电脑' : '添加 / 配对电脑'}</span>
          </button>
          <button
            type="button"
            className="secondary-cta"
            onClick={() => {
              setError(undefined)
              setPairModalOpen(true)
            }}
          >
            配对码连接
          </button>
        </section>

        {notice && <div className="banner ok" onClick={() => { setNotice(undefined) }}>{notice}</div>}
        {error && !pairModalOpen && <div className="banner err">{error}</div>}

        <section className="section">
          <div className="section-head">
            <h2>我的电脑 ({hosts.length})</h2>
            {probing && <span className="muted">检测在线状态…</span>}
          </div>

          {hosts.length === 0 ? (
            <div className="empty-card">
              <div className="empty-title">还没有绑定的电脑</div>
              <p>
                在电脑端打开 <strong>未来Ai → 设置 → 手机远程控制</strong>，开启开关后使用本 App 扫描二维码即可随时远程发对话、切换多模型协作与审批工具。
              </p>
            </div>
          ) : (
            <div className="host-list">
              {hosts.map((host) => {
                const probe = probes[host.deviceId]
                const statusTone = probe?.online ? (probe.via === 'lan' ? 'lan' : 'relay') : 'offline'
                const statusLabel = probe?.online
                  ? (probe.via === 'lan' ? '局域网极速直连' : '云端中转在线')
                  : '暂未在线'
                return (
                  <article key={host.deviceId} className="host-card">
                    <button
                      type="button"
                      className="host-main"
                      onClick={() => { handleConnect(host) }}
                    >
                      <div className="host-row">
                        <span className="host-name">{probe?.deviceName ?? host.deviceName}</span>
                        <span className={`pill pill-${statusTone}`}>
                          <i className="dot" />
                          {statusLabel}
                        </span>
                      </div>
                      <div className="host-meta">
                        <span>ID: {host.deviceId}</span>
                        {host.relayUrl && <span>中转: {host.relayUrl.replace(/^https?:\/\//, '')}</span>}
                      </div>
                    </button>
                    <div className="host-foot">
                      <button
                        type="button"
                        className="enter-btn"
                        onClick={() => { handleConnect(host) }}
                      >
                        进入远程对话 →
                      </button>
                      <button
                        type="button"
                        className="ghost-danger"
                        onClick={() => { removeHost(host.deviceId) }}
                      >
                        移除
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </section>
      </main>

      {pairModalOpen && (
        <div className="modal-backdrop" onClick={() => { setPairModalOpen(false) }}>
          <div className="modal" onClick={(e) => { e.stopPropagation() }}>
            <div className="modal-head">
              <h3>配对电脑端 未来Ai</h3>
              <button type="button" className="icon-btn" onClick={() => { setPairModalOpen(false) }}>✕</button>
            </div>
            <div className="tabs">
              <button type="button" className={pairMode === 'paste' ? 'tab active' : 'tab'} onClick={() => { setPairMode('paste') }}>
                粘贴配对码 / 链接
              </button>
              <button type="button" className={pairMode === 'manual' ? 'tab active' : 'tab'} onClick={() => { setPairMode('manual') }}>
                手动输入
              </button>
            </div>
            {error && <div className="banner err">{error}</div>}
            {pairMode === 'paste' ? (
              <div className="form">
                <label className="field">
                  <span>从电脑端复制的配对 JSON 或网页直连链接</span>
                  <textarea
                    rows={4}
                    placeholder='{"v":1,"deviceId":"wl_...","code":"..."} 或 https://relay.weilai.chat/__pair?...'
                    value={pasteText}
                    onChange={(e) => { setPasteText(e.target.value) }}
                  />
                </label>
                <div className="modal-actions">
                  {isNativeMobile() && (
                    <button type="button" className="secondary-cta" onClick={() => { void handleScanQr() }}>
                      调用相机扫码
                    </button>
                  )}
                  <button
                    type="button"
                    className="primary-cta"
                    disabled={busy || !pasteText.trim()}
                    onClick={() => { void completePairing(pasteText) }}
                  >
                    {busy ? '配对中…' : '立即配对'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="form">
                <label className="field">
                  <span>中转服务器地址</span>
                  <input
                    type="url"
                    placeholder="https://relay.weilai.chat"
                    value={manualRelay}
                    onChange={(e) => { setManualRelay(e.target.value) }}
                  />
                </label>
                <label className="field">
                  <span>本机设备 ID</span>
                  <input
                    type="text"
                    placeholder="wl_xxxxxxxxxxxx"
                    value={manualDeviceId}
                    onChange={(e) => { setManualDeviceId(e.target.value) }}
                  />
                </label>
                <label className="field">
                  <span>8 位配对码</span>
                  <input
                    type="text"
                    placeholder="例如 K7M3P9X2"
                    value={manualCode}
                    onChange={(e) => { setManualCode(e.target.value.toUpperCase()) }}
                  />
                </label>
                <button
                  type="button"
                  className="primary-cta"
                  disabled={busy}
                  onClick={() => { void handleManualPair() }}
                >
                  {busy ? '配对中…' : '确认配对'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {settingsOpen && (
        <div className="modal-backdrop" onClick={() => { setSettingsOpen(false) }}>
          <div className="modal" onClick={(e) => { e.stopPropagation() }}>
            <div className="modal-head">
              <h3>手机端设置</h3>
              <button type="button" className="icon-btn" onClick={() => { setSettingsOpen(false) }}>✕</button>
            </div>
            <div className="form">
              <label className="field">
                <span>手机设备名称（显示在电脑端已配对列表中）</span>
                <input
                  type="text"
                  value={settings.mobileName}
                  onChange={(e) => { setSettings({ ...settings, mobileName: e.target.value }) }}
                />
              </label>
              <label className="field">
                <span>默认中转服务器地址（选填）</span>
                <input
                  type="url"
                  placeholder="https://relay.weilai.chat"
                  value={settings.defaultRelayUrl}
                  onChange={(e) => { setSettings({ ...settings, defaultRelayUrl: e.target.value }) }}
                />
              </label>
              <button type="button" className="primary-cta" onClick={handleSaveSettings}>
                保存设置
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
