/** Browser entry for the Web client. */
import '@deepseek-ai/dsh-client-ui-theme/brand-font.css'
import './mobile.css'
import { AppWebEntry, applyIndexInjections } from '@deepseek-ai/dsh-client-web'

interface DesktopBootGlobal {
  dshDesktopBoot?: {
    failed(message: string): Promise<void>
    ready(): Promise<{ injections: Parameters<typeof applyIndexInjections>[0]; streamBaseUrl: string }>
  }
}
const desktop = (globalThis as DesktopBootGlobal).dshDesktopBoot
const reportFailure = (reason: unknown): void => {
  if (desktop === undefined) throw reason
  void desktop.failed(reason instanceof Error ? reason.message : String(reason)).catch(console.error)
}

try {
  const el = document.getElementById('root')
  if (el === null) throw new Error('web app: missing #root')
  const entry = new AppWebEntry(el)
  if (desktop !== undefined) {
    const gate = (globalThis as { __DSH_BOOT_READY__?: PromiseWithResolvers<void> }).__DSH_BOOT_READY__
    if (gate === undefined) throw new Error('desktop web: boot readiness is missing')
    void desktop.ready().then(async ({ injections, streamBaseUrl }) => {
      const transport = globalThis as { __DSH_TRANSPORT__?: { ownsHost: boolean; streamBaseUrl: string } }
      transport.__DSH_TRANSPORT__ = { ownsHost: true, streamBaseUrl }
      await applyIndexInjections(injections, src => new Promise<void>((resolve, reject) => {
        const script = document.createElement('script')
        script.src = src
        script.onload = () => { resolve() }
        script.onerror = () => { reject(new Error(`desktop web: failed to load ${src}`)) }
        document.head.append(script)
      }))
      gate.resolve()
    }).catch((error: unknown) => { gate.reject(error) })
  }
  void entry.run(desktop === undefined ? undefined : reportFailure)
  if (desktop === undefined && window.name === 'weilai-mobile-app') {
    const backBtn = document.createElement('button')
    backBtn.type = 'button'
    backBtn.textContent = '← 切换电脑'
    Object.assign(backBtn.style, {
      position: 'fixed',
      right: '12px',
      top: 'calc(10px + env(safe-area-inset-top, 0px))',
      zIndex: '9999',
      padding: '6px 12px',
      borderRadius: '999px',
      border: '1px solid rgba(148,163,184,0.35)',
      background: 'rgba(11,8,45,0.82)',
      color: '#eef2ff',
      fontSize: '12px',
      fontWeight: '600',
      backdropFilter: 'blur(12px)',
      cursor: 'pointer',
    })
    backBtn.addEventListener('click', () => { window.history.back() })
    document.body.append(backBtn)
  }
} catch (reason) {
  reportFailure(reason)
}
