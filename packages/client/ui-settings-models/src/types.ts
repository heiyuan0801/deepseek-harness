/** Models settings plugin configuration shared by the Host and Client faces; types only. */
import type { Volatile } from '@deepseek-ai/cordis'

/** Onboarding choices delivered through the browser's synced Config. */
export interface ModelsConfig {
  /** Offer the browser API-key step automatically when no native shell owns credential onboarding. */
  credentialOnboarding: Volatile<boolean>
  /** Offer the product preview notice in Web clients. */
  welcomeNotice: Volatile<boolean>
}
