/** WeiLai brand occupants for the sidebar. */
import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { WeilaiLocale } from './locales.ts'
import css from './Weilai.module.css'

/** @param props - requested mark size. @returns the WeiLai chat mark. */
export function WeilaiMark({ size }: SidebarBrandMarkOwnerProps) {
  return <svg className={css.mark} viewBox="0 0 32 32" width={size} height={size} aria-hidden="true">
    <path fill="currentColor" d="M16 2.5c-7.5 0-13.5 5.2-13.5 12 0 3.5 1.6 6.6 4.3 8.8l-1 5.7 6.6-3c1.2.3 2.4.5 3.6.5 7.5 0 13.5-5.2 13.5-12S23.5 2.5 16 2.5Z" />
    <path d="m8.5 11.5 3.5 7 4-6 4 6 3.5-7" className={css.markLine} fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

/** @param props - localized product name. @returns the sidebar wordmark. */
export function WeilaiName({ t }: WeilaiLocale) {
  return <span className={css.wordmark}>{t('brand')}</span>
}
