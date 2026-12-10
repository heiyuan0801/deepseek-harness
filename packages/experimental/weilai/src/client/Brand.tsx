/** 未来Ai brand occupants for the sidebar. */
import { useId } from 'react'
import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { WeilaiLocale } from './locales.ts'
import css from './Weilai.module.css'

/** @param props - requested mark size. @returns the 未来Ai luminous W emblem. */
export function WeilaiMark({ size }: SidebarBrandMarkOwnerProps) {
  const id = useId()
  const bgId = `${id}-bg`
  const wId = `${id}-w`
  const starId = `${id}-star`
  return <svg className={css.mark} viewBox="0 0 64 64" width={size} height={size} fill="none" aria-hidden="true">
    <defs>
      <linearGradient id={bgId} x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#1E0775" />
        <stop offset="55%" stopColor="#0D0746" />
        <stop offset="100%" stopColor="#07052E" />
      </linearGradient>
      <linearGradient id={wId} x1="10" y1="22" x2="54" y2="46" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#C084FC" />
        <stop offset="48%" stopColor="#60A5FA" />
        <stop offset="100%" stopColor="#22D3EE" />
      </linearGradient>
      <linearGradient id={starId} x1="32" y1="9" x2="32" y2="33" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#FFFFFF" />
        <stop offset="100%" stopColor="#38BDF8" />
      </linearGradient>
    </defs>
    <rect width="64" height="64" rx="15" fill={`url(#${bgId})`} />
    <path d="M10.5 23.5c3.2 0 5.4 3.4 7.8 9.2l4.2 10.6c1.5 3.7 4.7 3.7 6.3.1l3.2-7.1 3.2 7.1c1.6 3.6 4.8 3.6 6.3-.1l4.2-10.6c2.4-5.8 4.6-9.2 7.8-9.2" stroke={`url(#${wId})`} strokeWidth="5.2" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M32 10.5c.8 6.4 2.4 8.8 8.8 9.6-6.4.8-8 3.2-8.8 9.6-.8-6.4-2.4-8.8-8.8-9.6 6.4-.8 8-3.2 8.8-9.6Z" fill={`url(#${starId})`} />
  </svg>
}

/** @param props - localized product name. @returns the sidebar wordmark. */
export function WeilaiName({ t }: WeilaiLocale) {
  return <span className={css.wordmark}>{t('brand')}</span>
}
