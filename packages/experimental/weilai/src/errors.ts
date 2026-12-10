/** Safe diagnostics shared by the host HTTP API and image tools. */
import { HarnessError } from '@deepseek-ai/dsh-error'

/** A failure whose message may be shown to the owner or logged as a tool result. */
export class WeilaiError extends HarnessError {
  constructor(message: string, override readonly code: `WEILAI_${string}`, readonly status: number, options?: ErrorOptions) {
    super(message, code, options)
  }
}
