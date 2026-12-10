/** Beautified WeiLai sign-in, registration, TOTP and API-key forms. */
import { useCallback, useEffect, useState, type ChangeEvent, type SubmitEvent } from 'react'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { WEILAI_DEFAULT_BASE_URL } from '../types.ts'
import { WeilaiMark } from './Brand.tsx'
import type { WeilaiLocale } from './locales.ts'
import { useWeilai, type WeilaiClientStore } from './store.ts'
import css from './WeilaiAuth.module.css'

type AuthTab = 'login' | 'register' | 'api_key'
type LoginProps = WeilaiLocale & { store: WeilaiClientStore }

function extractHttpLinks(items: readonly Record<string, unknown>[]): Map<string, string> {
  const links = new Map<string, string>()
  for (const item of items) {
    const rawUrl = typeof item.url === 'string' ? item.url : typeof item.endpoint === 'string' ? item.endpoint : ''
    if (!/^https?:\/\//i.test(rawUrl)) continue
    try {
      const parsed = new URL(rawUrl)
      if (parsed.username || parsed.password) continue
      const title = item.label ?? item.name ?? item.title
      links.set(parsed.href, typeof title === 'string' && title.trim() !== '' ? title.trim() : parsed.host)
    } catch (_invalidUrl) {
      continue
    }
  }
  return links
}

/** @param props - localized sign-in/register form and shared state. @returns the inline authentication form. */
export function WeilaiLoginForm({ store, t }: LoginProps) {
  const state = useWeilai(store)
  const settings = state.publicSettings
  const registrationAllowed = settings?.registrationEnabled !== false
  const emailVerifyRequired = settings?.emailVerifyEnabled === true
  const promoCodeEnabled = settings?.promoCodeEnabled === true
  const invitationCodeEnabled = settings?.invitationCodeEnabled === true

  const [tab, setTab] = useState<AuthTab>('login')
  const [baseUrl, setBaseUrl] = useState(WEILAI_DEFAULT_BASE_URL)
  const [showCustomUrl, setShowCustomUrl] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [verifyCode, setVerifyCode] = useState('')
  const [promoCode, setPromoCode] = useState('')
  const [invitationCode, setInvitationCode] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [imageApiKey, setImageApiKey] = useState('')
  const [defaultImageModel, setDefaultImageModel] = useState('')
  const [challenge, setChallenge] = useState<{ tempToken: string; maskedEmail?: string | undefined }>()
  const [totpCode, setTotpCode] = useState('')
  const [countdown, setCountdown] = useState(0)
  const [codeSentNotice, setCodeSentNotice] = useState(false)

  const busy = state.loading.login === true || state.status?.restoring === true
  const sendingCode = state.loading.verifyCode === true

  const endpoints = extractHttpLinks(settings?.customEndpoints ?? [])
  const orderedEndpoints = new Map<string, string>([[`${WEILAI_DEFAULT_BASE_URL}/`, t('primaryEndpoint')]])
  if (!endpoints.has('https://api.weilai.chat/')) orderedEndpoints.set('https://api.weilai.chat/', t('hongKongEndpoint'))
  for (const [url, label] of endpoints) {
    if (!orderedEndpoints.has(url)) orderedEndpoints.set(url, label)
  }

  useEffect(() => {
    if (store.getSnapshot().publicSettings === undefined) void store.loadPublicSettings()
  }, [store])

  useEffect(() => {
    if (countdown <= 0) return
    const timer = window.setInterval(() => {
      setCountdown(current => (current <= 1 ? 0 : current - 1))
    }, 1000)
    return () => { window.clearInterval(timer) }
  }, [countdown])

  const resetChallenge = useCallback(() => {
    setChallenge(undefined)
    setTotpCode('')
    store.clearLoginError()
  }, [store])

  const switchTab = useCallback((next: AuthTab) => {
    setTab(next)
    setCodeSentNotice(false)
    resetChallenge()
  }, [resetChallenge])

  const selectEndpoint = useCallback((url: string) => {
    const normalized = url.replace(/\/$/, '')
    setBaseUrl(normalized)
    setShowCustomUrl(false)
    void store.loadPublicSettings(normalized)
  }, [store])

  const handleSendCode = useCallback(() => {
    const trimmedEmail = email.trim()
    if (!trimmedEmail || sendingCode || countdown > 0) return
    setCodeSentNotice(false)
    void store.sendVerifyCode({ baseUrl, email: trimmedEmail }).then((result) => {
      if (result !== undefined) {
        setCodeSentNotice(true)
        setCountdown(result.countdown > 0 ? result.countdown : 60)
      }
    })
  }, [baseUrl, countdown, email, sendingCode, store])

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (challenge !== undefined) {
      void store.verify2FA({ tempToken: challenge.tempToken, totpCode })
      return
    }
    if (tab === 'login') {
      void store.loginAccount({ baseUrl, email: email.trim(), password }).then((result) => {
        if (result !== undefined && 'requires2FA' in result) {
          setPassword('')
          setChallenge(result)
        }
      })
      return
    }
    if (tab === 'register') {
      void store.registerAccount({
        baseUrl,
        email: email.trim(),
        password,
        verifyCode: verifyCode.trim() || undefined,
        promoCode: promoCode.trim() || undefined,
        invitationCode: invitationCode.trim() || undefined,
      })
      return
    }
    void store.loginApiKey({
      baseUrl,
      apiKey: apiKey.trim(),
      imageApiKey: imageApiKey.trim() || undefined,
      defaultImageModel: defaultImageModel.trim() || undefined,
    })
  }

  const quickLinks = extractHttpLinks(settings?.customMenuItems ?? [])
  const error = state.error.login ?? state.error.verifyCode ?? state.error.status
  const tabs: readonly { id: AuthTab; label: string }[] = [
    { id: 'login', label: t('accountLogin') },
    ...registrationAllowed ? [{ id: 'register' as const, label: t('registerTab') }] : [],
    { id: 'api_key', label: t('apiKeyLogin') },
  ]

  return (
    <div className={css.inlineBody}>
      {challenge === undefined && (
        <div className={css.tabBar} role="tablist" aria-label={t('loginMode')}>
          {tabs.map(item => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              disabled={busy}
              className={`${css.tabBtn} ${tab === item.id ? css.tabBtnActive : ''}`}
              onClick={() => { switchTab(item.id) }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}

      {challenge === undefined && (
        <div className={css.endpointRow}>
          <div className={css.endpointChips}>
            {[...orderedEndpoints].map(([url, name]) => {
              const active = !showCustomUrl && baseUrl.replace(/\/$/, '') === url.replace(/\/$/, '')
              return (
                <button
                  key={url}
                  type="button"
                  disabled={busy}
                  title={url}
                  className={`${css.endpointChip} ${active ? css.endpointChipActive : ''}`}
                  onClick={() => { selectEndpoint(url) }}
                >
                  <span>{name}</span>
                </button>
              )
            })}
          </div>
          <button type="button" className={css.customToggle} onClick={() => { setShowCustomUrl(value => !value) }}>
            {t('customServer')}
          </button>
        </div>
      )}

      <form className={css.form} onSubmit={handleSubmit} aria-busy={busy}>
        {challenge !== undefined ? (
          <div className={css.totpCard}>
            <div className={css.totpBadge}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3Z" strokeLinejoin="round" />
                <path d="m9.5 12 2 2 3.5-4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <p className={css.heroSubtitle}>{t('totpHint')} {challenge.maskedEmail}</p>
            <input
              className={css.totpInput}
              value={totpCode}
              onChange={(event: ChangeEvent<HTMLInputElement>) => {
                setTotpCode(event.target.value.replace(/\D/g, '').slice(0, 6))
              }}
              placeholder="000000"
              autoComplete="one-time-code"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              disabled={busy}
            />
          </div>
        ) : (
          <>
            {showCustomUrl && (
              <div className={css.field}>
                <label className={css.label}>{t('server')}</label>
                <div className={css.inputShell}>
                  <svg className={css.inputIcon} width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
                  </svg>
                  <input
                    className={css.input}
                    type="url"
                    required
                    value={baseUrl}
                    disabled={busy}
                    onChange={(event) => { setBaseUrl(event.target.value) }}
                  />
                </div>
              </div>
            )}

            {(tab === 'login' || tab === 'register') && (
              <>
                <div className={css.field}>
                  <label className={css.label}>{t('email')}</label>
                  <div className={css.inputShell}>
                    <svg className={css.inputIcon} width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                      <rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="m4 7 8 6 8-6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <input
                      className={css.input}
                      name="email"
                      type="email"
                      autoComplete="username"
                      placeholder={t('emailPlaceholder')}
                      value={email}
                      required
                      disabled={busy}
                      onChange={(event) => { setEmail(event.target.value) }}
                    />
                  </div>
                </div>

                {tab === 'register' && emailVerifyRequired && (
                  <div className={css.field}>
                    <label className={css.label}>{t('verifyCode')}</label>
                    <div className={css.codeRow}>
                      <div className={css.inputShell}>
                        <svg className={css.inputIcon} width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                          <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3Z" strokeLinejoin="round" />
                        </svg>
                        <input
                          className={css.input}
                          name="verifyCode"
                          type="text"
                          inputMode="numeric"
                          placeholder={t('verifyCodePlaceholder')}
                          value={verifyCode}
                          required
                          disabled={busy}
                          onChange={(event) => { setVerifyCode(event.target.value) }}
                        />
                      </div>
                      <button
                        type="button"
                        className={css.sendCodeBtn}
                        disabled={busy || sendingCode || countdown > 0 || email.trim() === ''}
                        onClick={handleSendCode}
                      >
                        {countdown > 0 ? t('resendIn', { seconds: String(countdown) }) : t('sendCode')}
                      </button>
                    </div>
                  </div>
                )}

                <div className={css.field}>
                  <label className={css.label}>{t('password')}</label>
                  <div className={css.inputShell}>
                    <svg className={css.inputIcon} width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                      <rect x="4" y="11" width="16" height="10" rx="2.5" /><path d="M8 11V7a4 4 0 0 1 8 0v4" strokeLinecap="round" />
                    </svg>
                    <input
                      className={css.input}
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete={tab === 'register' ? 'new-password' : 'current-password'}
                      placeholder={tab === 'register' ? t('newPasswordPlaceholder') : t('passwordPlaceholder')}
                      value={password}
                      minLength={tab === 'register' ? 6 : 1}
                      required
                      disabled={busy}
                      onChange={(event) => { setPassword(event.target.value) }}
                    />
                    <button
                      type="button"
                      className={css.eyeBtn}
                      aria-label={t(showPassword ? 'hidePassword' : 'showPassword')}
                      onClick={() => { setShowPassword(value => !value) }}
                    >
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                        <path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z" />
                        <circle cx="12" cy="12" r="3" />
                        {showPassword && <path d="M3 3l18 18" strokeLinecap="round" />}
                      </svg>
                    </button>
                  </div>
                </div>

                {tab === 'register' && promoCodeEnabled && (
                  <div className={css.field}>
                    <label className={css.label}>{t('promoCode')} ({t('optional')})</label>
                    <div className={css.inputShell}>
                      <input
                        className={css.input}
                        name="promoCode"
                        placeholder={t('optional')}
                        value={promoCode}
                        disabled={busy}
                        onChange={(event) => { setPromoCode(event.target.value) }}
                      />
                    </div>
                  </div>
                )}

                {tab === 'register' && invitationCodeEnabled && (
                  <div className={css.field}>
                    <label className={css.label}>{t('invitationCode')} ({t('optional')})</label>
                    <div className={css.inputShell}>
                      <input
                        className={css.input}
                        name="invitationCode"
                        placeholder={t('optional')}
                        value={invitationCode}
                        disabled={busy}
                        onChange={(event) => { setInvitationCode(event.target.value) }}
                      />
                    </div>
                  </div>
                )}
              </>
            )}

            {tab === 'api_key' && (
              <>
                <div className={css.field}>
                  <label className={css.label}>{t('chatKey')}</label>
                  <div className={css.inputShell}>
                    <svg className={css.inputIcon} width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                      <circle cx="8" cy="15" r="4" /><path d="M11 12l8-8m-3 0h3v3" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <input
                      className={css.input}
                      name="apiKey"
                      type="password"
                      autoComplete="off"
                      placeholder={t('chatKeyPlaceholder')}
                      value={apiKey}
                      required
                      disabled={busy}
                      onChange={(event) => { setApiKey(event.target.value) }}
                    />
                  </div>
                </div>

                <div className={css.field}>
                  <label className={css.label}>{t('imageKey')} ({t('optional')})</label>
                  <div className={css.inputShell}>
                    <input
                      className={css.input}
                      name="imageApiKey"
                      type="password"
                      autoComplete="off"
                      placeholder={t('imageKeyPlaceholder')}
                      value={imageApiKey}
                      disabled={busy}
                      onChange={(event) => { setImageApiKey(event.target.value) }}
                    />
                  </div>
                </div>

                <div className={css.field}>
                  <label className={css.label}>{t('defaultModel')} ({t('optional')})</label>
                  <div className={css.inputShell}>
                    <input
                      className={css.input}
                      name="defaultImageModel"
                      placeholder="gpt-image-2.5-flare"
                      value={defaultImageModel}
                      disabled={busy}
                      onChange={(event) => { setDefaultImageModel(event.target.value) }}
                    />
                  </div>
                </div>
              </>
            )}
          </>
        )}

        {codeSentNotice && <div className={css.successBanner} role="status">{t('codeSent')}</div>}
        {error !== undefined && <div className={css.errorBanner} role="alert">{t(error)}</div>}

        <div className={css.actionsRow}>
          {challenge !== undefined && (
            <button type="button" className={css.secondaryBtn} disabled={busy} onClick={resetChallenge}>
              {t('back')}
            </button>
          )}
          <button
            type="submit"
            className={css.submitBtn}
            disabled={busy || (challenge !== undefined && totpCode.length !== 6)}
          >
            {t(
              state.status?.restoring
                ? 'restoring'
                : busy
                  ? 'working'
                  : challenge !== undefined
                    ? 'verify'
                    : tab === 'register'
                      ? 'createAccount'
                      : 'signIn',
            )}
          </button>
        </div>
      </form>

      {(quickLinks.size > 0 || settings?.siteSubtitle) && (
        <footer className={css.footer}>
          {settings?.siteSubtitle && <p className={css.footerText}>{settings.siteSubtitle}</p>}
          {quickLinks.size > 0 && (
            <nav className={css.quickLinks} aria-label={t('quickLinks')}>
              {[...quickLinks].map(([url, name]) => (
                <a key={url} className={css.quickLink} href={url} target="_blank" rel="noreferrer">
                  {name}
                </a>
              ))}
            </nav>
          )}
        </footer>
      )}
    </div>
  )
}

/** @param props - localized dialog and shared state. @returns the beautified dismissible WeiLai sign-in/register modal. */
export function WeilaiLoginModal({ store, t }: LoginProps) {
  const { loginOpen } = useWeilai(store)
  return (
    <Modal open={loginOpen} headless onClose={store.closeLogin} title={t('signIn')} className={css.dialog ?? ''}>
      <div className={css.modalShell}>
        <header className={css.heroHeader}>
          <button type="button" className={css.closeBtn} aria-label={t('close')} onClick={store.closeLogin}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" strokeLinecap="round" />
            </svg>
          </button>
          <div className={css.brandRow}>
            <span className={css.emblem}><WeilaiMark size={24} /></span>
            <div>
              <h2 className={css.heroTitle}>{t('brand')}</h2>
              <p className={css.heroSubtitle}>{t('welcome')}</p>
            </div>
          </div>
        </header>
        <div className={css.modalBody}>
          <WeilaiLoginForm store={store} t={t} />
        </div>
      </div>
    </Modal>
  )
}
