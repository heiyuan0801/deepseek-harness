import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { brandNumber } from '@deepseek-ai/dsh-brand'
import { WeilaiAuthStore, toPublicWeilaiConfig } from '../src/store.ts'
import { maskWeilaiApiKey } from '../src/types.ts'
import type { WeilaiKeyId, WeilaiStoredConfig, WeilaiUserId } from '../src/types.ts'

const direct = { mode: 'api_key', baseUrl: 'https://gateway.example', apiKey: 'private-direct-1234' } satisfies WeilaiStoredConfig
const account = {
  mode: 'account', baseUrl: direct.baseUrl, accessToken: 'private-access', refreshToken: 'private-refresh',
  user: { id: brandNumber<WeilaiUserId>(1), email: 'owner@example.test' },
  keys: [{ id: brandNumber<WeilaiKeyId>(2), name: 'Chat', key: 'private-group-9876', status: 'active' }],
} satisfies WeilaiStoredConfig

describe('WeiLai auth store', () => {
  let folder: string
  let file: string
  let store: WeilaiAuthStore

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'weilai-store-'))
    file = join(folder, 'weilai-auth.json')
    store = new WeilaiAuthStore(file)
  })
  afterEach(async () => rm(folder, { recursive: true, force: true }))

  it('writes complete private credential records and clears them idempotently', async () => {
    expect(await store.read()).toBeNull()
    await store.write(direct)
    expect(await store.read()).toEqual(direct)
    await store.write(account)
    expect(await store.read()).toEqual(account)
    const info = await stat(file)
    if (process.platform !== 'win32') expect(info.mode & 0o777).toBe(0o600)
    expect(await readdir(folder)).toEqual(['weilai-auth.json'])
    expect(await readFile(file, 'utf8')).toBe(`${JSON.stringify(account)}\n`)
    await store.clear()
    await store.clear()
    expect(await store.read()).toBeNull()
  })

  it('keeps one complete record when atomic replacements overlap', async () => {
    await Promise.all([store.write(direct), store.write(account)])
    expect([direct, account]).toContainEqual(await store.read())
    expect(await readdir(folder)).toEqual(['weilai-auth.json'])
  })

  it('reports corrupt data without including credentials in the message', async () => {
    await writeFile(file, '{"mode":"api_key", "apiKey":"private-direct"')
    await expect(store.read()).rejects.toMatchObject({ code: 'WEILAI_STORE_READ' })
    expect(await readFile(file, 'utf8')).toContain('private-direct')
  })

  it('projects masked keys and removes both account tokens', () => {
    expect(toPublicWeilaiConfig(direct)).toEqual({ mode: 'api_key', baseUrl: direct.baseUrl, maskedApiKey: '••••1234' })
    const projected = toPublicWeilaiConfig(account)
    expect(projected).toMatchObject({ mode: 'account', user: account.user, keys: [{ id: 2, maskedKey: '••••9876' }] })
    expect(JSON.stringify(projected)).not.toContain('private-')
    expect(maskWeilaiApiKey('abc')).toBe('••••')
    expect(maskWeilaiApiKey()).toBe('')
  })
})
