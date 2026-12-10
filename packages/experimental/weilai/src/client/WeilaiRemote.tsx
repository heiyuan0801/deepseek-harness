/** Desktop settings panel for 未来Ai mobile remote control (LAN + Cloud Relay + QR pairing). */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, Pill, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WeilaiRemotePairedDevice, WeilaiRemoteRelayStatus } from '../types.ts'
import type { WeilaiLocale, WeilaiLocaleKey } from './locales.ts'
import { encodeQrSvgPath } from './qrcode.ts'
import { useWeilai, type WeilaiClientStore } from './store.ts'
import css from './WeilaiRemote.module.css'

function relayBadge(status: WeilaiRemoteRelayStatus, t: WeilaiLocale['t']): { tone: 'ok' | 'warn' | 'error' | 'idle'; label: string } {
  switch (status) {
    case 'connected': return { tone: 'ok', label: t('remoteStatusRelayConnected') }
    case 'connecting': return { tone: 'warn', label: t('remoteStatusRelayConnecting') }
    case 'unconfigured': return { tone: 'warn', label: t('remoteStatusRelayUnconfigured') }
    case 'error': return { tone: 'error', label: t('remoteStatusRelayError') }
    default: return { tone: 'idle', label: t('remoteStatusOff') }
  }
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function PairedDeviceRow({ device, busy, onRevoke, t }: WeilaiLocale & {
  device: WeilaiRemotePairedDevice
  busy: boolean
  onRevoke: (id: string) => void
}) {
  const handleRevoke = useCallback(() => { onRevoke(device.id) }, [device.id, onRevoke])
  return <li className={css.deviceRow}>
    <div className={css.deviceInfo}>
      <div className={css.deviceHead}>
        <span>{device.name}</span>
        <Pill>{t(device.via === 'lan' ? 'remoteViaLan' : 'remoteViaRelay')}</Pill>
      </div>
      <span className={css.deviceSub}>{t('remoteLastSeen', { time: formatTime(device.lastSeenAt) })}</span>
    </div>
    <Button size="sm" disabled={busy} onClick={handleRevoke}>{t('remoteRevoke')}</Button>
  </li>
}

/** @param props - shared WeiLai store and locale helper. @returns the mobile remote control settings section. */
export function WeilaiRemoteSection({ store, t }: WeilaiLocale & { store: WeilaiClientStore }) {
  const state = useWeilai(store)
  const remote = state.remote
  const busy = state.loading.remote === true

  const [deviceName, setDeviceName] = useState('')
  const [lanEnabled, setLanEnabled] = useState(true)
  const [lanPort, setLanPort] = useState('3088')
  const [relayEnabled, setRelayEnabled] = useState(true)
  const [relayUrl, setRelayUrl] = useState('')
  const [relaySecret, setRelaySecret] = useState('')
  const [toast, setToast] = useState<WeilaiLocaleKey>()

  useEffect(() => {
    void store.loadRemote()
  }, [store])

  useEffect(() => {
    if (!remote) return
    setDeviceName(remote.deviceName)
    setLanEnabled(remote.lanEnabled)
    setLanPort(String(remote.lanPort))
    setRelayEnabled(remote.relayEnabled)
    setRelayUrl(remote.relayUrl)
  }, [remote])

  useEffect(() => {
    if (!remote?.enabled || remote.relayStatus !== 'connecting') return
    const timer = window.setInterval(() => { void store.loadRemote() }, 4000)
    return () => { window.clearInterval(timer) }
  }, [remote?.enabled, remote?.relayStatus, store])

  const qrContent = useMemo(() => {
    if (!remote?.enabled) return ''
    return JSON.stringify(remote.pairingPayload)
  }, [remote])

  const qrSvg = useMemo(() => {
    if (!qrContent) return undefined
    try {
      return encodeQrSvgPath(qrContent, 3)
    } catch {
      return undefined
    }
  }, [qrContent])

  const toggleMaster = useCallback(() => {
    if (!remote) return
    void store.updateRemote({ enabled: !remote.enabled })
  }, [remote, store])

  const saveConfig = useCallback(() => {
    const parsedPort = Number.parseInt(lanPort, 10)
    const safePort = Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535 ? parsedPort : 3088
    void store.updateRemote({
      deviceName: deviceName.trim() || undefined,
      lanEnabled,
      lanPort: safePort,
      relayEnabled,
      relayUrl: relayUrl.trim(),
      ...(relaySecret.trim() ? { relaySecret: relaySecret.trim() } : {}),
    }).then((updated) => {
      if (updated) {
        setRelaySecret('')
        setToast('remoteSaved')
      }
    })
  }, [deviceName, lanEnabled, lanPort, relayEnabled, relaySecret, relayUrl, store])

  const rotateCode = useCallback(() => {
    void store.rotateRemoteCode()
  }, [store])

  const copyText = useCallback((value: string) => {
    void navigator.clipboard.writeText(value).then(() => { setToast('remoteCopied') }).catch(() => undefined)
  }, [])

  const copyDirectUrl = useCallback(() => {
    if (remote?.directPairUrl) copyText(remote.directPairUrl)
  }, [copyText, remote?.directPairUrl])

  const copyQrPayload = useCallback(() => {
    if (qrContent) copyText(qrContent)
  }, [copyText, qrContent])

  const toggleLan = useCallback(() => { setLanEnabled(v => !v) }, [])
  const toggleRelay = useCallback(() => { setRelayEnabled(v => !v) }, [])

  const revoke = useCallback((mobileId: string) => {
    void store.revokeRemoteDevice(mobileId).then((updated) => {
      if (updated) setToast('remoteRevoked')
    })
  }, [store])

  const dismissToast = useCallback(() => { setToast(undefined) }, [])
  const relayInfo = relayBadge(remote?.relayStatus ?? 'disabled', t)

  return <section className={css.wrap}>
    <div className={css.hero}>
      <div className={css.heroTop}>
        <div>
          <h3 className={css.heroTitle}>{t('remoteTitle')}</h3>
          <p className={css.heroSub}>{t('remoteSubtitle')}</p>
        </div>
        <div className={css.badges}>
          {remote?.enabled ? <>
            {remote.lanEnabled && remote.lanActivePort !== undefined && <span className={css.badge} data-tone="ok">
              <span className={css.dot} />{t('remoteStatusLanReady', { port: String(remote.lanActivePort) })}
            </span>}
            {remote.relayEnabled && <span className={css.badge} data-tone={relayInfo.tone}>
              <span className={css.dot} />{relayInfo.label}
            </span>}
          </> : <span className={css.badge} data-tone="idle"><span className={css.dot} />{t('remoteStatusOff')}</span>}
        </div>
      </div>

      <div className={css.toggleRow}>
        <div className={css.toggleText}>
          <span className={css.toggleTitle}>{t('remoteMasterLabel')}</span>
          <span className={css.toggleHint}>{t('remoteMasterHint')}</span>
        </div>
        <button type="button" role="switch" aria-checked={remote?.enabled === true} disabled={busy || !remote}
          className={css.switch} onClick={toggleMaster}>
          <span className={css.switchThumb} />
        </button>
      </div>
      {state.error.remote && <p className={css.error}>{t(state.error.remote)}</p>}
      {remote?.lanError && <p className={css.error}>{remote.lanError}</p>}
      {remote?.relayError && <p className={css.error}>{remote.relayError}</p>}
    </div>

    {remote?.enabled && <div className={css.qrCard}>
      <div className={css.qrBox}>
        {qrSvg && <svg className={css.qrSvg} viewBox={`0 0 ${String(qrSvg.viewBox)} ${String(qrSvg.viewBox)}`}
          shapeRendering="crispEdges" role="img" aria-label={t('remoteQrTitle')}>
          <rect width={qrSvg.viewBox} height={qrSvg.viewBox} fill="#ffffff" />
          <path d={qrSvg.path} fill="#0b082d" />
        </svg>}
      </div>
      <div className={css.qrMeta}>
        <h3>{t('remoteQrTitle')}</h3>
        <p>{t('remoteQrHint')}</p>
        <div className={css.codeGrid}>
          <div className={css.codeBox}>
            <span className={css.codeLabel}>{t('remotePairCode')}</span>
            <span className={css.codeValue}>{remote.pairingCode}</span>
          </div>
          <div className={css.codeBox}>
            <span className={css.codeLabel}>{t('remoteDeviceId')}</span>
            <span className={css.codeValue}>{remote.deviceId}</span>
          </div>
        </div>
        <div className={css.actionRow}>
          <Button size="sm" disabled={busy} onClick={rotateCode}>{t('remoteRotateCode')}</Button>
          {remote.directPairUrl && <Button size="sm" variant="primary" onClick={copyDirectUrl}>{t('remoteCopyLink')}</Button>}
          <Button size="sm" onClick={copyQrPayload}>{t('remoteCopyPayload')}</Button>
        </div>
      </div>
    </div>}

    <div className={css.card}>
      <h3>{t('remoteSettingsHeading')}</h3>
      <div className={css.fieldGrid}>
        <label className={css.field}>
          <span>{t('remoteDeviceName')}</span>
          <input className={css.input} value={deviceName} onChange={(e) => { setDeviceName(e.target.value) }} maxLength={64} />
        </label>
        <label className={css.field}>
          <span>{t('remoteLanPort')}</span>
          <input className={css.input} type="number" min={1024} max={65535} value={lanPort}
            onChange={(e) => { setLanPort(e.target.value) }} />
        </label>
      </div>

      <div className={css.toggleRow}>
        <span className={css.toggleTitle}>{t('remoteLanLabel')}</span>
        <button type="button" role="switch" aria-checked={lanEnabled} className={css.switch} onClick={toggleLan}>
          <span className={css.switchThumb} />
        </button>
      </div>

      {remote && remote.lanUrls.length > 0 && <div className={css.field}>
        <span>{t('remoteLanAddresses')}</span>
        <div className={css.lanChips}>
          {remote.lanUrls.map(url => <span key={url} className={css.lanChip}>{url}</span>)}
        </div>
      </div>}

      <div className={css.toggleRow}>
        <span className={css.toggleTitle}>{t('remoteRelayLabel')}</span>
        <button type="button" role="switch" aria-checked={relayEnabled} className={css.switch} onClick={toggleRelay}>
          <span className={css.switchThumb} />
        </button>
      </div>

      <div className={css.fieldGrid}>
        <label className={css.field}>
          <span>{t('remoteRelayUrl')}</span>
          <input className={css.input} value={relayUrl} placeholder={t('remoteRelayUrlPlaceholder')}
            onChange={(e) => { setRelayUrl(e.target.value) }} />
        </label>
        <label className={css.field}>
          <span>{t('remoteRelaySecret')}</span>
          <input className={css.input} type="password" value={relaySecret} placeholder={t('remoteRelaySecretPlaceholder')}
            onChange={(e) => { setRelaySecret(e.target.value) }} />
          {remote?.hasRelaySecret && <span className={css.muted}>{t('remoteRelaySecretSaved')}</span>}
        </label>
      </div>

      <div className={css.actionRow}>
        <Button size="sm" variant="primary" disabled={busy || !remote} onClick={saveConfig}>{t('remoteSave')}</Button>
      </div>
    </div>

    <div className={css.card}>
      <h3>{t('remotePairedHeading', { count: String(remote?.pairedDevices.length ?? 0) })}</h3>
      {!remote || remote.pairedDevices.length === 0 ? <p className={css.muted}>{t('remotePairedEmpty')}</p> : (
        <ul className={css.deviceList}>
          {remote.pairedDevices.map(dev => (
            <PairedDeviceRow key={dev.id} device={dev} busy={busy} onRevoke={revoke} t={t} />
          ))}
        </ul>
      )}
    </div>

    {toast && <Toast text={t(toast)} onDone={dismissToast} />}
  </section>
}
