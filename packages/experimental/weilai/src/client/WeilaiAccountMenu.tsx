/** Sidebar WeiLai account and settings launcher. */
import { useCallback, useRef, useState } from 'react'
import { Button, IconEllipsisOutlineMedium, Menu, Pill, Toast, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { WeilaiMark } from './Brand.tsx'
import type { WeilaiLocale, WeilaiLocaleKey } from './locales.ts'
import { useWeilai, type WeilaiClientStore } from './store.ts'
import css from './Weilai.module.css'

/** @param props - sidebar geometry, settings and image navigation, and account state. @returns the sidebar launcher. */
export function WeilaiAccountMenu({ store, openImage, wide, openSettings, t }: WeilaiLocale & PropsRuntime<'settings.launcher'> & {
  store: WeilaiClientStore
  openImage: () => void
}) {
  const state = useWeilai(store)
  const config = state.status?.config
  const user = config?.mode === 'account' ? config.user : undefined
  const label = user?.username || user?.email || t(config ? 'apiKeyLogin' : 'signIn')
  const [open, setOpen] = useState(false)
  const [notice, setNotice] = useState<WeilaiLocaleKey>()
  const trigger = useRef<HTMLButtonElement>(null)
  const items: MenuEntry[] = config ? [
    { id: 'account', label: t('navAccount') },
    { id: 'collab', label: t('navCollab') },
    { id: 'remote', label: t('navRemote') },
    { id: 'image', label: t('navImage') },
    { id: 'refresh', label: t('refresh'), disabled: state.loading.account === true },
    { id: 'settings', label: t('settings') },
    { id: 'sign-out', label: t('signOut'), danger: true, disabled: state.loading.account === true },
  ] : [
    { id: 'collab', label: t('navCollab') },
    { id: 'remote', label: t('navRemote') },
    { id: 'settings', label: t('settings') },
  ]

  const select = useCallback((id: string) => {
    setOpen(false)
    trigger.current?.focus()
    if (id === 'account') openSettings('weilai-account')
    if (id === 'collab') store.openCollab()
    if (id === 'remote') openSettings('weilai-remote')
    if (id === 'settings') openSettings()
    if (id === 'image') openImage()
    if (id === 'refresh' || id === 'sign-out') {
      const request = id === 'refresh' ? store.refreshStatus(true) : store.logout()
      void request.then(() => { setNotice(store.getSnapshot().error.account) })
    }
  }, [openSettings, openImage, store])

  const closeMenu = useCallback(() => { setOpen(false) }, [])
  const toggleMenu = useCallback(() => { setOpen(value => !value) }, [])
  const returnFocus = useCallback(() => trigger.current, [])
  const dismissNotice = useCallback(() => { setNotice(undefined) }, [])

  return <div className={css.launcher} data-wide={wide}>
    {!config && <Button className={css.loginButton} variant="primary" size="sm" title={label} aria-label={label}
      icon={<WeilaiMark size={17} />} onClick={store.openLogin}>{wide && label}</Button>}
    <Menu open={open} onClose={closeMenu} onSelect={select}
      items={items} side="top" portal autoFocus returnFocus={returnFocus}
      anchor={<Button ref={trigger} className={config ? css.accountButton : undefined} size="sm" aria-haspopup="menu" aria-expanded={open}
        title={config ? label : t('settings')} aria-label={config ? t('accountMenu') : t('settings')}
        onClick={toggleMenu}>
        {config ? <><span className={css.avatar}><WeilaiMark size={18} /></span>
          {wide && <><span className={css.accountLabel}>{label}</span>
            {user?.balance !== undefined && <Pill>{t('balanceValue', { amount: user.balance.toFixed(2) })}</Pill>}
          </>}</> : <IconEllipsisOutlineMedium size={16} />}
      </Button>} />
    {notice && <Toast text={t(notice)} onDone={dismissNotice} />}
  </div>
}
