/** Register WeiLai browser branding, account navigation, and the image studio. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { createWeilaiClientApi } from './api.ts'
import { WeilaiMark, WeilaiName } from './Brand.tsx'
import { en, zh } from './locales.ts'
import { ModelLabel } from './ModelLabel.ts'
import { WeilaiClientStore } from './store.ts'
import { WeilaiAccountMenu } from './WeilaiAccountMenu.tsx'
import { WeilaiAccountSection } from './WeilaiAccountSection.tsx'
import { WeilaiCollabComposerPill, WeilaiCollabModal, WeilaiCollabSection } from './WeilaiCollab.tsx'
import { WeilaiImageIcon, WeilaiImagePanel } from './WeilaiImagePanel.tsx'
import { WeilaiLoginModal } from './WeilaiLoginModal.tsx'
import { WeilaiRemoteSection } from './WeilaiRemote.tsx'

export { WEILAI_API_PREFIX } from '../types.ts'

/** Browser plugin name. */
export const name = 'weilai-client'

/** Services used to install UI contributions and select the image panel. */
export const inject = ['slots', 'locale', 'layout']

const panelId = brandString<MainPanelId>('weilai-image')
const welcomeKey = 'weilai:welcome-shown'

function shouldOpenWelcome(): boolean {
  try {
    if (window.sessionStorage.getItem(welcomeKey)) return false
    window.sessionStorage.setItem(welcomeKey, '1')
    return true
  } catch (_storageUnavailable) {
    return true
  }
}

/**
 * Install WeiLai surfaces and load the owner status without delaying Client startup.
 * @param ctx - Client plugin context.
 */
export function apply(ctx: Context): void {
  const lifetime = new AbortController()
  const store = new WeilaiClientStore(createWeilaiClientApi(document.baseURI, fetch, lifetime.signal), lifetime.signal)
  const provideStore = () => ({ store })
  const openImage = () => { ctx.layout.selectPanel(panelId) }
  ctx.effect(() => ctx.locale.register('weilai', { zh, en }))
  const t = ctx.locale.bind('weilai')

  ctx.slots.inject('sidebar.brand.mark', () => ctx.slots.register({ name: 'sidebar.brand.mark' }, WeilaiMark))
  ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register({ name: 'sidebar.brand.name', locale: 'weilai' }, WeilaiName))
  ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({ name: 'conversation.input.model.label' }, ModelLabel))
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left', id: 'weilai-collab-pill', order: 20, locale: 'weilai', inject: provideStore,
  }, WeilaiCollabComposerPill))
  ctx.slots.inject('settings.launcher', () => ctx.slots.register({
    name: 'settings.launcher', locale: 'weilai', inject: () => ({ store, openImage }),
  }, WeilaiAccountMenu))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'weilai-login', locale: 'weilai', inject: provideStore,
  }, WeilaiLoginModal))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'weilai-collab', locale: 'weilai', inject: provideStore,
  }, WeilaiCollabModal))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'weilai-account', order: -10, label: () => t('navAccount'), locale: 'weilai', inject: provideStore,
  }, WeilaiAccountSection))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'weilai-collab', order: -5, label: () => t('navCollab'), locale: 'weilai', inject: provideStore,
  }, WeilaiCollabSection))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'weilai-remote', order: -3, label: () => t('navRemote'), locale: 'weilai', inject: provideStore,
  }, WeilaiRemoteSection))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: panelId, locale: 'weilai', inject: provideStore,
  }, WeilaiImagePanel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: panelId, order: 15, label: () => t('navImage'), locale: 'weilai',
  }, WeilaiImageIcon))

  ctx.effect(function* () {
    let retry: number | undefined
    yield () => { lifetime.abort(); window.clearTimeout(retry) }
    async function initialize(): Promise<void> {
      await Promise.all([store.refreshStatus(), store.loadCollab()])
      if (lifetime.signal.aborted) return
      const { status } = store.getSnapshot()
      if (status?.restoring) retry = window.setTimeout(() => { void initialize() }, 900)
      else if (status?.config === null && shouldOpenWelcome()) store.openLogin()
    }
    void initialize()
  })
}
