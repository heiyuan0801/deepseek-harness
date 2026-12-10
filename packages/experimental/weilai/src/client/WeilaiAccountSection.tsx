/** Account summary, default preferences, and the account key directory. */
import { useCallback, useEffect, useState, type ChangeEvent, type MouseEvent, type SubmitEvent } from 'react'
import { Button, Input, Pill, Tag, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { isWeilaiImageOnlyGroup } from '../types.ts'
import type { WeilaiApiKeyItem, WeilaiGroupId, WeilaiKeyId, WeilaiKeyPreferences, WeilaiPublicConfig } from '../types.ts'
import { ErrorBanner, Field, ModelChips } from './controls.tsx'
import type { WeilaiLocale } from './locales.ts'
import { useWeilai, type WeilaiClientState, type WeilaiClientStore } from './store.ts'
import { WeilaiLoginForm } from './WeilaiLoginModal.tsx'
import css from './Weilai.module.css'

type Props = WeilaiLocale & { store: WeilaiClientStore }
type AccountProps = Props & { config: WeilaiPublicConfig; state: WeilaiClientState }

function eligible(key: WeilaiApiKeyItem): boolean {
  return key.status === 'active' && (!key.expiresAt || Date.parse(key.expiresAt) > Date.now())
    && (!key.quota || (key.quotaUsed ?? 0) < key.quota)
}

function canUseForChat(key: WeilaiApiKeyItem): boolean {
  return !isWeilaiImageOnlyGroup(key.groupName ?? key.group?.name ?? key.name)
}

function DefaultPreferences({ config, state, store, t }: AccountProps) {
  const [chat, setChat] = useState<WeilaiKeyId | null>()
  const [image, setImage] = useState<WeilaiKeyId | null>()
  const [model, setModel] = useState<string>()
  const [saved, setSaved] = useState(false)
  const busy = state.loading.account
  const selectedModel = model ?? config.defaultImageModel ?? ''
  const keys = state.keys.filter(eligible)
  const chatKeys = keys.filter(canUseForChat)

  const changeModel = useCallback((event: ChangeEvent<HTMLInputElement>) => { setModel(event.target.value) }, [])
  const dismissSaved = useCallback(() => { setSaved(false) }, [])

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const preference: WeilaiKeyPreferences = {
      chatKeyId: chat, imageKeyId: image, defaultImageModel: model === undefined ? undefined : model.trim() || null,
    }
    void store.selectKeys(preference).then((result) => {
      if (!result) return
      setChat(undefined)
      setImage(undefined)
      setModel(undefined)
      setSaved(true)
    })
  }

  return <form className={css.card} onSubmit={submit}>
    <h3>{t('defaults')}</h3>
    {config.mode === 'account' ? <div className={css.grid}>
      <Field label={t('chatKey')}><select className={css.control} disabled={busy}
        value={(chat === undefined ? config.defaultChatKeyId : chat) ?? ''}
        onChange={(event) => { setChat(chatKeys.find(key => String(key.id) === event.target.value)?.id ?? null) }}>
        <option value="">{t('automatic')}</option>
        {chatKeys.map(key => <option key={key.id} value={key.id}>{key.name}</option>)}
      </select></Field>
      <Field label={t('imageKey')}><select className={css.control} disabled={busy}
        value={(image === undefined ? config.defaultImageKeyId : image) ?? ''}
        onChange={(event) => { setImage(keys.find(key => String(key.id) === event.target.value)?.id ?? null) }}>
        <option value="">{t('automatic')}</option>
        {keys.map(key => <option key={key.id} value={key.id}>{key.name}</option>)}
      </select></Field>
    </div> : <dl className={css.facts}>
      <div><dt>{t('chatKey')}</dt><dd>{config.maskedApiKey}</dd></div>
      <div><dt>{t('imageKey')}</dt><dd>{config.maskedImageApiKey ?? t('automatic')}</dd></div>
    </dl>}
    <Field label={t('defaultModel')}><Input value={selectedModel} disabled={busy} placeholder={t('automatic')}
      onChange={changeModel} /></Field>
    <ModelChips value={selectedModel} onSelect={setModel} t={t} />
    <div className={css.actions}>
      <Button type="submit" variant="primary" disabled={busy || (chat === undefined && image === undefined && model === undefined)}>{t('save')}</Button>
    </div>
    {saved && <Toast text={t('saved')} tone="success" onDone={dismissSaved} />}
  </form>
}

function AccountKeys({ config, state, store, t }: Omit<AccountProps, 'config'> & { config: Extract<WeilaiPublicConfig, { mode: 'account' }> }) {
  const [filter, setFilter] = useState<WeilaiGroupId>()
  const [createOpen, setCreateOpen] = useState(false)
  const [created, setCreated] = useState(false)
  const [name, setName] = useState('')
  const [groupId, setGroupId] = useState<WeilaiGroupId>()
  const keys = filter === undefined ? state.keys : state.keys.filter(key => (key.group?.id ?? key.groupId) === filter)
  const busy = state.loading.account

  const selectFilter = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    setFilter(state.groups.find(group => String(group.id) === event.currentTarget.value)?.id)
  }, [state.groups])

  const selectKey = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const { value, dataset } = event.currentTarget
    const key = state.keys.find(key => String(key.id) === value)
    if (!key) return
    void store.selectKeys(dataset.keyKind === 'chat' ? { chatKeyId: key.id } : { imageKeyId: key.id })
  }, [state.keys, store])

  const toggleCreate = useCallback(() => { setCreateOpen(value => !value) }, [])
  const changeName = useCallback((event: ChangeEvent<HTMLInputElement>) => { setName(event.target.value) }, [])
  const dismissCreated = useCallback(() => { setCreated(false) }, [])

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    void store.createKey({ name: name.trim(), groupId }).then((result) => {
      if (!result) return
      setName('')
      setGroupId(undefined)
      setFilter(undefined)
      setCreateOpen(false)
      setCreated(true)
    })
  }

  return <section className={css.card}>
    <div className={css.heading}>
      <h3>{t('keys')}</h3>
      <Button size="sm" variant="outline" aria-expanded={createOpen} onClick={toggleCreate}>{t('createKey')}</Button>
    </div>
    {createOpen && <form className={css.createForm} onSubmit={submit}>
      <Field label={t('keyName')}><Input required value={name} disabled={busy} onChange={changeName} /></Field>
      <Field label={t('group')}><select className={css.control} disabled={busy} value={groupId ?? ''}
        onChange={(event) => { setGroupId(state.groups.find(group => String(group.id) === event.target.value)?.id) }}>
        <option value="">{t('ungrouped')}</option>
        {state.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
      </select></Field>
      <Button type="submit" variant="primary" disabled={busy || !name.trim()}>{t('createKey')}</Button>
    </form>}
    <div className={css.chips} role="group" aria-label={t('keyGroupFilter')}>
      <Pill active={filter === undefined} aria-pressed={filter === undefined} onClick={selectFilter}>{t('all')}</Pill>
      {state.groups.map(group => <Pill key={group.id} value={group.id} active={filter === group.id} aria-pressed={filter === group.id}
        onClick={selectFilter}>{group.name}</Pill>)}
    </div>
    <ErrorBanner text={state.error.keys && t(state.error.keys)} />
    {keys.length === 0 ? <p className={css.muted}>{t(state.loading.keys ? 'working' : 'noKeys')}</p> :
      <ul className={css.keyList}>{keys.map((key) => {
        const isChat = key.id === config.defaultChatKeyId
        const isImage = key.id === config.defaultImageKeyId
        const canChat = canUseForChat(key)
        const platform = key.group?.platform ?? key.platform
        return <li key={key.id} className={css.keyRow}>
          <div className={css.keyDetails}>
            <strong>{key.name}</strong><code>{key.maskedKey}</code>
            <div className={css.chips}>
              <Tag>{key.group?.name ?? key.groupName ?? t('ungrouped')}</Tag>
              {platform && <Tag tone="neutral">{platform}</Tag>}
              {isChat && <Tag tone="info">{t('chatActive')}</Tag>}
              {isImage && <Tag tone="success">{t('imageActive')}</Tag>}
            </div>
          </div>
          <div className={css.chips}>
            {!isChat && canChat && <Button size="sm" variant="outline" disabled={busy || !eligible(key)}
              value={key.id} data-key-kind="chat" onClick={selectKey}>{t('setChat')}</Button>}
            {!isImage && <Button size="sm" variant="outline" disabled={busy || !eligible(key)}
              value={key.id} data-key-kind="image" onClick={selectKey}>{t('setImage')}</Button>}
          </div>
        </li>
      })}</ul>}
    {created && <Toast text={t('created')} tone="success" onDone={dismissCreated} />}
  </section>
}

/** @param props - settings state and localized copy. @returns the WeiLai account settings section. */
export function WeilaiAccountSection({ store, t }: Props) {
  const state = useWeilai(store)
  const config = state.status?.config
  const accountId = config?.mode === 'account' ? config.user.id : undefined
  const server = config?.baseUrl
  useEffect(() => {
    if (accountId !== undefined) void store.loadKeys()
  }, [store, server, accountId])
  if (!config) return <div className={css.settings}><WeilaiLoginForm store={store} t={t} /></div>
  const routes = state.status?.groups ?? []
  const user = config.mode === 'account' ? config.user : undefined
  const error = state.error.account
  const identity = `${config.baseUrl}:${accountId ?? config.mode}`
  const refresh = useCallback(() => { void store.refreshStatus(true) }, [store])
  const logout = useCallback(() => { void store.logout() }, [store])
  return <div className={css.settings}>
    <section className={css.card}>
      <div className={css.heading}>
        <h3>{t('navAccount')}</h3>
        <div className={css.chips}>
          <Button size="sm" variant="outline" disabled={state.loading.account} onClick={refresh}>{t('refresh')}</Button>
          <Button size="sm" disabled={state.loading.account} onClick={logout}>{t('signOut')}</Button>
        </div>
      </div>
      <dl className={css.facts}>
        <div><dt>{t('server')}</dt><dd>{config.baseUrl}</dd></div>
        <div><dt>{t('loginMode')}</dt><dd>{t(config.mode === 'account' ? 'accountLogin' : 'apiKeyLogin')}</dd></div>
        {user && <div><dt>{t('email')}</dt><dd>{user.email}</dd></div>}
        <div><dt>{t('balance')}</dt><dd>{user?.balance === undefined ? t('unavailable') : t('balanceValue', { amount: user.balance.toFixed(2) })}</dd></div>
        <div><dt>{t('activeRoutes')}</dt><dd>{t('routeCount', { groups: routes.length, models: routes.reduce((total, route) => total + route.models.length, 0) })}</dd></div>
      </dl>
      <ErrorBanner text={error ? t(error) : state.status?.error ? t('requestFailed') : undefined} />
    </section>
    <DefaultPreferences key={identity} config={config} store={store} state={state} t={t} />
    {config.mode === 'account' && <AccountKeys key={identity} config={config} store={store} state={state} t={t} />}
    <section className={css.card}>
      <h3>{t('activeRoutes')}</h3>
      {routes.length ? <ul className={css.routeList}>{routes.map(route => <li key={route.provider}>
        <strong>{t('groupModels', { group: route.displayName, models: route.models.length })}</strong>
        <span className={css.muted}>{route.models.join(', ')}</span>
      </li>)}</ul> : <p className={css.muted}>{t('noRoutes')}</p>}
    </section>
  </div>
}
