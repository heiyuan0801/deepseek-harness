/** Brand icons for provider and WeiLai group tabs in the model selector. */
import type { ReactElement } from 'react'

/** Supported visual brand families in the model selector rail and trigger. */
export type ProviderBrand =
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'grok'
  | 'deepseek'
  | 'zhipu'
  | 'moonshot'
  | 'minimax'
  | 'qwen'
  | 'generic'

/**
 * Infer a provider brand family from a route id, group display name, and model ids.
 * @param providerId - route identifier.
 * @param providerName - human-readable group or provider name.
 * @param modelIds - optional model identifiers in the group.
 * @returns the matched brand family.
 */
export function resolveProviderBrand(
  providerId: string,
  providerName: string,
  modelIds: readonly string[] = [],
): ProviderBrand {
  const text = `${providerName} ${providerId} ${modelIds.slice(0, 4).join(' ')}`.toLowerCase()
  if (/(?:deepseek|深度求索)/.test(text)) return 'deepseek'
  if (/(?:claude|anthropic)/.test(text)) return 'anthropic'
  if (/(?:gemini|google)/.test(text)) return 'gemini'
  if (/(?:grok|xai)/.test(text)) return 'grok'
  if (/(?:gpt-|chatgpt|openai|codex|o[134]-)/.test(text)) return 'openai'
  if (/(?:glm|zhipu|智谱)/.test(text)) return 'zhipu'
  if (/(?:kimi|moonshot|月之暗面)/.test(text)) return 'moonshot'
  if (/(?:minimax)/.test(text)) return 'minimax'
  if (/(?:qwen|通义|千问)/.test(text)) return 'qwen'
  return 'generic'
}

/**
 * Render a crisp vector mark for a provider or model brand.
 * @param props - brand key and square pixel size.
 * @returns brand SVG element.
 */
export function ProviderBrandIcon({ brand, size = 18 }: {
  readonly brand: ProviderBrand
  readonly size?: number
}): ReactElement {
  switch (brand) {
    case 'openai':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12.02 2.75a4.6 4.6 0 0 0-4.38 3.2 4.6 4.6 0 0 0-3.07 2.24 4.64 4.64 0 0 0 .57 5.44 4.6 4.6 0 0 0 .39 3.77 4.64 4.64 0 0 0 5 2.22 4.6 4.6 0 0 0 3.47 1.63 4.64 4.64 0 0 0 4.42-3.22 4.6 4.6 0 0 0 3.06-2.23 4.64 4.64 0 0 0-.57-5.44 4.6 4.6 0 0 0-.39-3.77 4.64 4.64 0 0 0-5-2.21 4.6 4.6 0 0 0-3.5-1.63Z"
            stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"
          />
          <path
            d="M12 7.2v4.8m0 0 4.15 2.4M12 12 7.85 14.4M12 12l4.15-2.4M12 12 7.85 9.6M12 12v4.8"
            stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
          />
        </svg>
      )
    case 'anthropic':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <g stroke="#D97757" strokeWidth="1.9" strokeLinecap="round">
            <path d="M12 3.2v5.1M12 15.7v5.1M3.2 12h5.1M15.7 12h5.1M5.8 5.8l3.6 3.6M14.6 14.6l3.6 3.6M18.2 5.8l-3.6 3.6M9.4 14.6l-3.6 3.6" />
            <path d="M8.6 3.9l1.9 4.7M13.5 15.4l1.9 4.7M3.9 15.4l4.7-1.9M15.4 10.5l4.7-1.9" strokeWidth="1.4" />
          </g>
        </svg>
      )
    case 'gemini':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id="dsh-gemini-grad" x1="3" y1="20" x2="21" y2="4" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#3B82F6" />
              <stop offset="48%" stopColor="#8B5CF6" />
              <stop offset="78%" stopColor="#EC4899" />
              <stop offset="100%" stopColor="#F59E0B" />
            </linearGradient>
          </defs>
          <path
            d="M5.2 19.2C7.4 14.6 9.5 7 12 4.4c2.5 2.6 4.6 10.2 6.8 14.8-2.3-2.5-4.4-4.1-6.8-4.1s-4.5 1.6-6.8 4.1Z"
            fill="url(#dsh-gemini-grad)"
          />
        </svg>
      )
    case 'grok':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="7.2" stroke="currentColor" strokeWidth="1.8" />
          <path d="M5.2 18.8 19 5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
          <path d="M9.6 9.4 14.8 14.6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      )
    case 'deepseek':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M20.6 10.6c-.8-.3-1.7.1-2.3.8-.7-2.8-3.3-4.9-6.6-4.9-3.9 0-7.1 2.9-7.1 6.5 0 3.5 3.1 6.2 7.2 6.2 3.1 0 5.7-1.6 6.8-4 .7.3 1.6.1 2.1-.6.4-.6.4-1.4-.1-1.9.5-.6.6-1.7 0-2.1Z"
            fill="#4D6BFE"
          />
          <circle cx="10.2" cy="12" r="1.2" fill="#FFFFFF" />
          <path d="M12.6 14.8c1.1.4 2.4.2 3.3-.5" stroke="#FFFFFF" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      )
    case 'zhipu':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3.5" y="3.5" width="17" height="17" rx="4.5" fill="#1E293B" />
          <path d="M7.8 8.5h8.4l-8.4 7h8.4" stroke="#38BDF8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'moonshot':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" fill="#0F172A" />
          <path d="M14.8 7.5a5.2 5.2 0 1 0 0 9 4.3 4.3 0 1 1 0-9Z" fill="#F8FAFC" />
        </svg>
      )
    case 'minimax':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id="dsh-minimax-grad" x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#EC4899" />
              <stop offset="100%" stopColor="#F97316" />
            </linearGradient>
          </defs>
          <rect x="3.5" y="3.5" width="17" height="17" rx="5" fill="url(#dsh-minimax-grad)" />
          <path d="M7.5 15V9.2l3 3.6 3-3.6V15m3-5.8V15" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'qwen':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M12 3.2 19.6 7.6v8.8L12 20.8l-7.6-4.4V7.6L12 3.2Z" fill="#6366F1" />
          <path d="M12 7.5 16 9.8v4.4L12 16.5l-4-2.3V9.8L12 7.5Z" fill="#FFFFFF" />
        </svg>
      )
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3.5" y="3.5" width="17" height="17" rx="4.5" fill="currentColor" opacity="0.9" />
          <path d="M12 7.2 16.4 9.7v4.6L12 16.8l-4.4-2.5V9.7L12 7.2Z" stroke="#FFFFFF" strokeWidth="1.6" strokeLinejoin="round" />
        </svg>
      )
  }
}
