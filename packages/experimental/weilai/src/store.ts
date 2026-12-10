/** Private on-disk credentials and their explicit browser projection. */
import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { brandNumber } from '@deepseek-ai/dsh-brand'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { z } from 'zod'
import { WeilaiError } from './errors.ts'
import { maskWeilaiApiKey, normalizeWeilaiBaseUrl } from './types.ts'
import type { WeilaiApiKeyItem, WeilaiGroupId, WeilaiKeyId, WeilaiPublicConfig, WeilaiSecretKey, WeilaiStoredConfig, WeilaiUserId } from './types.ts'

const keyId = z.number().int().positive().transform(id => brandNumber<WeilaiKeyId>(id))
const groupId = z.number().int().positive().transform(id => brandNumber<WeilaiGroupId>(id))
const userId = z.number().int().positive().transform(id => brandNumber<WeilaiUserId>(id))
const nonEmpty = z.string().min(1)
const baseUrl = nonEmpty.transform(normalizeWeilaiBaseUrl)
const previousDefault = z.object({ provider: z.string(), model: z.string(), reasoningEffort: z.string().optional() }).optional()
const schema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('api_key'), baseUrl, apiKey: nonEmpty, previousDefault, imageApiKey: nonEmpty.optional(), defaultImageModel: nonEmpty.optional() }),
  z.object({
    mode: z.literal('account'), baseUrl, previousDefault, accessToken: nonEmpty, refreshToken: nonEmpty.optional(),
    user: z.object({
      id: userId, email: nonEmpty, username: z.string().optional(), balance: z.number().optional(), role: z.string().optional(),
    }),
    keys: z.array(z.object({
      id: keyId, name: nonEmpty, key: z.string(), status: nonEmpty, groupId: groupId.optional(),
      groupName: nonEmpty.optional(), platform: nonEmpty.optional(), expiresAt: z.string().optional(),
      quota: z.number().optional(), quotaUsed: z.number().optional(),
      group: z.object({ id: groupId, name: nonEmpty, platform: nonEmpty }).optional(),
    })),
    defaultChatKeyId: keyId.optional(), defaultImageKeyId: keyId.optional(), defaultImageModel: nonEmpty.optional(),
  }),
])

/**
 * Replace a WeiLai document using an exclusive, private sibling file.
 * @param file - destination document.
 * @param value - complete JSON record to persist.
 * @returns when the new document is visible at the final path.
 */
export async function writeWeilaiJsonFile(file: string, value: object): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const handle = await open(temporary, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(`${JSON.stringify(value)}\n`)
    } finally {
      await handle.close()
    }
    await rename(temporary, file)
  } catch (error) {
    try {
      await rm(temporary, { force: true })
    } catch (_cleanupError) {
      // A residual private sibling is outside the document's read path.
    }
    throw error
  }
}

/**
 * Return a key record with only display-safe metadata.
 * @param key - host-only key record.
 * @returns a detached key summary.
 */
export function toPublicWeilaiKey(key: WeilaiSecretKey): WeilaiApiKeyItem {
  return {
    id: key.id, name: key.name, maskedKey: maskWeilaiApiKey(key.key), status: key.status,
    groupId: key.groupId, groupName: key.groupName, platform: key.platform, expiresAt: key.expiresAt,
    quota: key.quota, quotaUsed: key.quotaUsed,
    group: key.group && { id: key.group.id, name: key.group.name, platform: key.group.platform },
  }
}

/**
 * Project Host credentials into the owner-facing configuration.
 * @param config - private sign-in state.
 * @returns account and key metadata safe to serialize to the browser.
 */
export function toPublicWeilaiConfig(config: WeilaiStoredConfig): WeilaiPublicConfig {
  const { baseUrl, defaultImageModel } = config
  if (config.mode === 'api_key') return {
    mode: config.mode, baseUrl, defaultImageModel, maskedApiKey: maskWeilaiApiKey(config.apiKey),
    maskedImageApiKey: config.imageApiKey === undefined ? undefined : maskWeilaiApiKey(config.imageApiKey),
  }
  const { id, email, username, balance, role } = config.user
  return {
    mode: config.mode, baseUrl, user: { id, email, username, balance, role }, keys: config.keys.map(toPublicWeilaiKey),
    defaultChatKeyId: config.defaultChatKeyId, defaultImageKeyId: config.defaultImageKeyId, defaultImageModel,
  }
}

/** Reads and atomically replaces the auth file for one Harness home. */
export class WeilaiAuthStore {
  constructor(private readonly file = join(dshHomePath(), 'weilai-auth.json')) {}

  /**
   * Load a complete credential record.
   * @returns credentials, or null when the file does not exist.
   * @throws WeilaiError when existing credentials cannot be read or decoded.
   */
  async read(): Promise<WeilaiStoredConfig | null> {
    try {
      const value: unknown = JSON.parse(await readFile(this.file, 'utf8'))
      return schema.parse(value)
    } catch (cause) {
      if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') return null
      throw new WeilaiError('Could not read WeiLai credentials. Check the auth file or sign in again.', 'WEILAI_STORE_READ', 500, { cause })
    }
  }

  /**
   * Replace the credential record using a private file in the same directory.
   * @param config - full credential record to persist.
   * @returns when the new record is visible at the final path.
   */
  async write(config: WeilaiStoredConfig): Promise<void> {
    try {
      await writeWeilaiJsonFile(this.file, config)
    } catch (cause) {
      throw new WeilaiError('Could not save WeiLai credentials. Check permissions on the Harness home.', 'WEILAI_STORE_WRITE', 500, { cause })
    }
  }

  /**
   * Remove the persisted sign-in, including when already signed out.
   * @returns when subsequent reads see no credentials.
   */
  async clear(): Promise<void> {
    try {
      await rm(this.file, { force: true })
    } catch (cause) {
      throw new WeilaiError('Could not remove WeiLai credentials. Check permissions on the Harness home.', 'WEILAI_STORE_WRITE', 500, { cause })
    }
  }
}
