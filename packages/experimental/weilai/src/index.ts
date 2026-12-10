/** Opt-in WeiLai.Chat authentication, chat catalog, collaboration, and image tools. */
import type { Context } from '@deepseek-ai/cordis'
import { dshPath } from '@deepseek-ai/dsh-home-paths'
import z from '@deepseek-ai/schemastery'
import { WeilaiAuth } from './auth.ts'
import { WeilaiCollabManager } from './collab.ts'
import { registerWeilaiHttpApi } from './http-api.ts'
import { registerWeilaiImageTools } from './image-tools.ts'
import { WeilaiRemoteManager } from './remote.ts'
import { WeilaiAuthStore } from './store.ts'

/** Loader name for the WeiLai Host plugin. */
export const name = 'weilai'

/** Host services required for routes, tools, and owner admission. */
export const inject = ['llm', 'tools', 'webServer', 'connection', 'connection.authentication']

/** Host deployment settings. */
export interface Config {
  /** Auth file override. Defaults to `$DSH_HOME/weilai-auth.json`. */
  authFile?: string
  /** Collaboration preferences override. Defaults to `$DSH_HOME/weilai-collab.json`. */
  collabFile?: string
  /** Remote access preferences override. Defaults to `$DSH_HOME/weilai-remote.json`. */
  remoteFile?: string
  /** Saved PNG and image history directory override. Defaults to `$DSH_HOME/data/weilai/images`. */
  outputDir?: string
  /** Maximum duration of one upstream HTTP request and its response body. */
  requestTimeoutMs: number
}

/** Loader schema for the WeiLai Host plugin. */
export const Config: z<Partial<Config>, Config> = z.object({
  authFile: z.string().min(1).required(false),
  collabFile: z.string().min(1).required(false),
  remoteFile: z.string().min(1).required(false),
  outputDir: z.string().min(1).required(false),
  requestTimeoutMs: z.number().step(1).min(1).max(2_147_483_647).default(180_000),
}).default({})

/**
 * Install the owner API and image tools. Restoring a saved sign-in runs asynchronously.
 * @param ctx - scoped plugin context.
 * @param config - deployment settings.
 */
export function apply(ctx: Context, config: Config): void {
  const lifecycle = new AbortController()
  const outputDir = config.outputDir ?? dshPath('data', 'weilai', 'images')
  const fetchFn: typeof fetch = (input, init) => {
    const signals = [lifecycle.signal, AbortSignal.timeout(config.requestTimeoutMs)]
    if (init?.signal) signals.push(init.signal)
    return fetch(input, { ...init, signal: AbortSignal.any(signals) })
  }
  const collab = new WeilaiCollabManager(ctx, config.collabFile)
  const remote = new WeilaiRemoteManager(ctx, { filePath: config.remoteFile })
  const auth = new WeilaiAuth(ctx, new WeilaiAuthStore(config.authFile), fetchFn, lifecycle.signal, groups => collab.syncWithRoutes(groups))
  ctx.effect(function* () {
    yield async () => {
      lifecycle.abort()
      await remote.dispose()
      await auth.dispose()
      await collab.dispose()
    }
    void auth.restore()
    void remote.start()
  }, 'weilai: sign-in lifecycle')
  registerWeilaiHttpApi(ctx, auth, collab, remote, outputDir, fetchFn, lifecycle.signal)
  registerWeilaiImageTools(ctx, () => auth.getConfig(), outputDir, fetchFn)
}
