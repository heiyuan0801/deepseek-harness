import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deleteWeilaiImageHistoryEntry, editWeilaiImage, generateWeilaiImage, listWeilaiImageHistory, resolveWeilaiImageSize,
} from '../src/image-service.ts'
import type { WeilaiStoredConfig } from '../src/types.ts'

const config = { mode: 'api_key', baseUrl: 'https://gateway.example', apiKey: 'private-image-key' } satisfies WeilaiStoredConfig
const params = { model: 'gpt-image-2.5-flare', prompt: 'A sleeping cat', size: '4k' }

it.each([
  ['1:1', '1024x1024'], ['3:2', '1536x1024'], ['16:9', '1536x1024'], ['4:3', '1536x1024'],
  ['2:3', '1024x1536'], ['9:16', '1024x1536'], ['3:4', '1024x1536'], ['auto', 'auto'],
])('resolves the %s aspect ratio to %s', (ratio, size) => {
  expect(resolveWeilaiImageSize(undefined, ratio)).toBe(size)
  expect(resolveWeilaiImageSize('auto', ratio)).toBe(size)
  expect(resolveWeilaiImageSize('4k', ratio)).toBe('4k')
})

it('keeps the size default for unspecified and unrecognized ratios', () => {
  expect(resolveWeilaiImageSize()).toBeUndefined()
  expect(resolveWeilaiImageSize(undefined, '5:2')).toBeUndefined()
  expect(resolveWeilaiImageSize('auto', '5:2')).toBe('auto')
})

describe('WeiLai image operations', () => {
  let folder: string
  let png: Buffer
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'weilai-images-'))
    png = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } }).png().toBuffer()
  })
  afterEach(async () => rm(folder, { recursive: true, force: true }))

  it('saves a base64 generation and returns a stable preview URL', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      data: [{ b64_json: png.toString('base64'), revised_prompt: 'A blue cat taking a nap' }],
    }))
    const result = await generateWeilaiImage(config, params, folder, fetchFn)
    expect(result).toMatchObject({
      filePath: join(folder, result.filename), previewUrl: `/weilai/api/images/${result.filename}`, revisedPrompt: 'A blue cat taking a nap',
    })
    expect(result.items).toEqual([{
      filename: result.filename, filePath: result.filePath, previewUrl: result.previewUrl, revisedPrompt: result.revisedPrompt,
    }])
    expect((await sharp(await readFile(result.filePath)).metadata())).toMatchObject({ format: 'png', width: 2, height: 2 })
    expect(fetchFn).toHaveBeenCalledWith(`${config.baseUrl}/v1/images/generations`, expect.objectContaining({
      method: 'POST', headers: { authorization: `Bearer ${config.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...params, n: 1 }),
    }))
  })

  it('saves and indexes every image from a generation response in upstream order', async () => {
    const base64 = png.toString('base64')
    const prompts = ['Front view', 'Side view']
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      data: prompts.map(revised_prompt => ({ b64_json: base64, revised_prompt })),
    }))
    const result = await generateWeilaiImage(config, { ...params, size: 'auto', aspectRatio: '16:9', quality: 'high', n: 2 }, folder, fetchFn)
    expect(fetchFn).toHaveBeenCalledWith(`${config.baseUrl}/v1/images/generations`, expect.objectContaining({
      body: JSON.stringify({ ...params, size: '1536x1024', quality: 'high', n: 2 }),
    }))
    expect(result).toMatchObject(result.items[0] ?? {})
    expect(new Set(result.items.map(item => item.filename)).size).toBe(2)
    expect(await Promise.all(result.items.map(item => readFile(item.filePath)))).toEqual([png, png])
    const timestamp: unknown = expect.any(Number)
    expect(await listWeilaiImageHistory(folder)).toEqual(result.items.map((item, index) => ({
      ...item, id: item.filename.slice(0, -4), model: params.model, prompt: params.prompt, mode: 'generate',
      size: '1536x1024', aspectRatio: '16:9', quality: 'high', revisedPrompt: prompts[index], createdAt: timestamp,
    })))
  })

  it.each([[0, 1], [2.9, 2], [20, 4], [Number.NaN, 1]])('clamps request count %s to %s', async (n, count) => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ b64_json: png.toString('base64') }] }))
    await generateWeilaiImage(config, { ...params, n }, folder, fetchFn)
    expect(fetchFn).toHaveBeenCalledWith(`${config.baseUrl}/v1/images/generations`, expect.objectContaining({
      body: JSON.stringify({ ...params, n: count }),
    }))
  })

  it('downloads a URL with no gateway key and saves JPEG results as PNG', async () => {
    const imageUrl = 'https://cdn.example/result.jpg'
    const jpeg = await sharp(png).jpeg().toBuffer()
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ data: [{ url: imageUrl }] }))
      .mockResolvedValueOnce(new Response(Uint8Array.from(jpeg)))
    const result = await generateWeilaiImage(config, params, folder, fetchFn)
    expect(fetchFn).toHaveBeenLastCalledWith(new URL(imageUrl), { redirect: 'error' })
    expect((await sharp(result.filePath).metadata()).format).toBe('png')
  })

  it('uploads a base64 source and a file mask as multipart blobs', async () => {
    const mask = join(folder, 'mask.png')
    await writeFile(mask, png)
    const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
      expect(url).toBe(`${config.baseUrl}/v1/images/edits`)
      expect(init?.headers).toEqual({ authorization: `Bearer ${config.apiKey}` })
      const form = init?.body
      expect(form).toBeInstanceOf(FormData)
      if (!(form instanceof FormData)) throw new TypeError('Expected multipart data')
      expect(form.get('model')).toBe(params.model)
      expect(form.get('prompt')).toBe(params.prompt)
      expect(form.get('size')).toBe('1024x1536')
      expect(form.get('n')).toBe('4')
      expect(form.has('aspectRatio')).toBe(false)
      for (const name of ['image', 'mask']) {
        const part = form.get(name)
        expect(part).toBeInstanceOf(Blob)
        if (!(part instanceof Blob)) throw new TypeError('Expected image blob')
        expect(part.type).toBe('image/png')
        expect(Buffer.from(await part.arrayBuffer())).toEqual(png)
      }
      return Response.json({ data: Array.from({ length: 4 }, () => ({ b64_json: png.toString('base64') })) })
    })
    const result = await editWeilaiImage(config, {
      ...params, size: 'auto', aspectRatio: '9:16', n: 5, image: `data:image/png;base64,${png.toString('base64')}`, mask,
    }, folder, fetchFn)
    expect((await sharp(result.filePath).metadata()).format).toBe('png')
    expect(result.items).toHaveLength(4)
    const history = await listWeilaiImageHistory(folder)
    expect(history).toHaveLength(4)
    for (const [index, item] of result.items.entries()) {
      expect(history[index]).toMatchObject({ ...item, mode: 'edit', size: '1024x1536', aspectRatio: '9:16' })
    }
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('removes partial batch files when a later image cannot be decoded', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      data: [{ b64_json: png.toString('base64') }, { b64_json: 'aW52YWxpZA==' }],
    }))
    await expect(generateWeilaiImage(config, { ...params, n: 2 }, folder, fetchFn)).rejects.toMatchObject({ code: 'WEILAI_IMAGE_DATA' })
    expect(await readdir(folder)).toEqual([])
  })

  it('returns an empty history for a missing or corrupt index and filters an absent PNG', async () => {
    expect(await listWeilaiImageHistory(folder)).toEqual([])
    await writeFile(join(folder, 'history.json'), 'broken JSON')
    expect(await listWeilaiImageHistory(folder)).toEqual([])
    await writeFile(join(folder, 'history.json'), '[{"filename":"../private.png"}]')
    expect(await listWeilaiImageHistory(folder)).toEqual([])
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({ data: [{ b64_json: png.toString('base64') }] }))
    const first = await generateWeilaiImage(config, params, folder, fetchFn)
    const second = await generateWeilaiImage(config, { ...params, prompt: 'Next' }, folder, fetchFn)
    await rm(second.filePath)
    expect(await listWeilaiImageHistory(folder)).toEqual([expect.objectContaining({ filename: first.filename })])
  })

  it('keeps the newest 100 indexed images and preserves PNGs pruned from the index', async () => {
    const history = Array.from({ length: 100 }, (_, index) => {
      const id = randomUUID()
      return { id, filename: `${id}.png`, mode: 'generate', model: params.model, prompt: params.prompt, createdAt: index }
    })
    await Promise.all(history.map(item => writeFile(join(folder, item.filename), png)))
    const oldest = history[0]
    if (oldest === undefined) throw new Error('Expected a seeded history')
    await writeFile(join(folder, 'history.json'), JSON.stringify(history))
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ b64_json: png.toString('base64') }] }))
    const newest = await generateWeilaiImage(config, params, folder, fetchFn)
    const entries = await listWeilaiImageHistory(folder)
    expect(entries.map(item => item.filename)).toEqual([newest.filename, ...history.slice(1).reverse().map(item => item.filename)])
    expect(await readFile(join(folder, oldest.filename))).toEqual(png)
  })

  it('serializes overlapping history updates and only deletes valid indexed filenames', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({ data: [{ b64_json: png.toString('base64') }] }))
    const first = await generateWeilaiImage(config, params, folder, fetchFn)
    expect(await deleteWeilaiImageHistoryEntry(folder, `../${first.filename}`)).toBe(false)
    const [deleted, second, third] = await Promise.all([
      deleteWeilaiImageHistoryEntry(folder, first.filename),
      generateWeilaiImage(config, { ...params, prompt: 'Second' }, folder, fetchFn),
      generateWeilaiImage(config, { ...params, prompt: 'Third' }, folder, fetchFn),
    ])
    expect(deleted).toBe(true)
    expect(await deleteWeilaiImageHistoryEntry(folder, first.filename)).toBe(false)
    await expect(readFile(first.filePath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await listWeilaiImageHistory(folder)).map(entry => entry.filename).sort()).toEqual([second.filename, third.filename].sort())
    expect((await readdir(folder)).sort()).toEqual([second.filename, third.filename, 'history.json'].sort())
  })

  it('does not upload a local file that is not an image', async () => {
    const path = join(folder, 'private.png')
    await writeFile(path, 'credentials')
    const fetchFn = vi.fn<typeof fetch>()
    await expect(editWeilaiImage(config, { ...params, image: path }, folder, fetchFn))
      .rejects.toMatchObject({ code: 'WEILAI_IMAGE_INPUT' })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('requires a usable key and rejects an empty upstream result', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [] }))
    await expect(generateWeilaiImage(null, params, folder, fetchFn)).rejects.toMatchObject({ code: 'WEILAI_IMAGE_KEY_REQUIRED' })
    expect(fetchFn).not.toHaveBeenCalled()
    await expect(generateWeilaiImage(config, params, folder, fetchFn)).rejects.toMatchObject({ code: 'WEILAI_IMAGE_DATA' })
  })
})
