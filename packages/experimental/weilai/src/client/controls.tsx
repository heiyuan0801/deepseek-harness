/** Shared WeiLai form presentation. */
import { useCallback, type MouseEvent, type ReactNode } from 'react'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { WEILAI_DEFAULT_IMAGE_MODELS } from '../types.ts'
import type { WeilaiLocale } from './locales.ts'
import css from './Weilai.module.css'

/** @param props - visible field label and its control. @returns a labeled form field. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className={css.field}><span>{label}</span>{children}</label>
}

/** @param props - error text to announce, if any. @returns the inline alert. */
export function ErrorBanner({ text }: { text?: string | undefined }) {
  return text ? <p className={css.error} role="alert">{text}</p> : null
}

/** @param props - current model and selection callback. @returns the shared image model suggestions. */
export function ModelChips({ value, onSelect, t }: WeilaiLocale & { value: string; onSelect: (model: string) => void }) {
  const select = useCallback((event: MouseEvent<HTMLButtonElement>) => { onSelect(event.currentTarget.value) }, [onSelect])
  return <div className={css.chips} role="group" aria-label={t('modelSuggestions')}>
    {WEILAI_DEFAULT_IMAGE_MODELS.map(model => <Pill key={model} value={model} active={model === value}
      aria-pressed={model === value} onClick={select}>{model}</Pill>)}
  </div>
}
