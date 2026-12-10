/** Submit WeiLai image requests and maintain a private index of the saved PNGs. */
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { z } from 'zod'
import { WeilaiError } from './errors.ts'
import { getUsableWeilaiKeys, pickDefaultWeilaiKeys, readWeilaiResponseBytes, requestWeilaiJson } from './sub2api.ts'
import { normalizeWeilaiBaseUrl, WEILAI_API_PREFIX, WEILAI_IMAGE_MAX_BYTES } from './types.ts'
import type {
  WeilaiImageBatchResult, WeilaiImageEditRequest, WeilaiImageGenerationRequest, WeilaiImageGenerationResult,
  WeilaiImageHistoryEntry, WeilaiStoredConfig,
} from './types.ts'

/** Maximum accepted bytes per encoded image before decoding into pixels. */
export { WEILAI_IMAGE_MAX_BYTES } from './types.ts'
/** Canonical lowercase UUID PNG basename accepted by the history API. */
export const WEILAI_IMAGE_FILENAME = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.png$/
const maxImageCount = 4
const historyLimit = 100
const maxImageBase64Length = Math.ceil(WEILAI_IMAGE_MAX_BYTES / 3) * 4
const imageResponseLimit = maxImageCount * maxImageBase64Length + 1024 * 1024
const imageBase64 = /^[A-Za-z0-9+/]+={0,2}$/
const imageDataUrl = /^data:(image\/(?:png|jpeg|webp));base64,([a-z0-9+/]+=*)$/i
const imageSchema = z.object({
  b64_json: z.string().nullish(), url: z.string().nullish(), revised_prompt: z.string().nullish(),
})
const resultSchema = z.object({ data: z.tuple([imageSchema], imageSchema) })
const historySchema = z.array(z.object({
  id: z.string().min(1),
  filename: z.string().regex(WEILAI_IMAGE_FILENAME),
  mode: z.enum(['generate', 'edit']),
  model: z.string(),
  prompt: z.string(),
  size: z.string().optional(),
  aspectRatio: z.string().optional(),
  quality: z.string().optional(),
  revisedPrompt: z.string().optional(),
  createdAt: z.number().int().nonnegative(),
}))
type HistoryRecord = z.infer<typeof historySchema>[number]
const historyWrites = new Map<string, Promise<void>>()

/**
 * Resolve dimensions supported by the OpenAI-compatible image endpoint.
 * @param size - explicit upstream size, or auto to let the ratio choose.
 * @param aspectRatio - optional ratio preset. Unknown ratios leave size unchanged.
 * @returns the resolved size, or undefined to use the upstream default.
 */
export function resolveWeilaiImageSize(size?: string, aspectRatio?: string): string | undefined {
  if (size !== undefined && size !== 'auto') return size
  switch (aspectRatio) {
    case '1:1': return '1024x1024'
    case '3:2': case '16:9': case '4:3': return '1536x1024'
    case '2:3': case '9:16': case '3:4': return '1024x1536'
    case 'auto': return 'auto'
    default: return size
  }
}

function resolveImageFields({ model, prompt, size, aspectRatio, quality, n = 1 }: WeilaiImageGenerationRequest) {
  const count = Math.min(maxImageCount, Math.max(1, Math.trunc(n) || 1))
  return { model, prompt, size: resolveWeilaiImageSize(size, aspectRatio), quality, n: count }
}

/**
 * Resolve credentials for image operations.
 * @param config - current sign-in, if one exists.
 * @returns the preferred image key, then an image-group key, then a shared chat key.
 */
export function resolveWeilaiImageKey(config: WeilaiStoredConfig | null): string {
  if (config?.mode === 'api_key') return config.imageApiKey ?? config.apiKey
  if (config?.mode === 'account') {
    const usable = getUsableWeilaiKeys(config.keys)
    const preferred = usable.find(key => key.id === config.defaultImageKeyId)
    const defaults = pickDefaultWeilaiKeys(usable)
    const key = preferred ?? defaults.image ?? defaults.chat
    if (key !== undefined) return key.key
  }
  throw new WeilaiError('Sign in to WeiLai or select a usable image key.', 'WEILAI_IMAGE_KEY_REQUIRED', 401)
}

function decodeBase64(value: string, status: number): Buffer {
  if (value.length > maxImageBase64Length) {
    throw new WeilaiError('The WeiLai image exceeds the byte limit.', 'WEILAI_IMAGE_TOO_LARGE', 413)
  }
  if (!imageBase64.test(value) || value.length % 4 === 1) {
    throw new WeilaiError('The WeiLai image has invalid base64 data.', 'WEILAI_IMAGE_DATA', status)
  }
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length > WEILAI_IMAGE_MAX_BYTES) {
    throw new WeilaiError('The WeiLai image exceeds the byte limit.', 'WEILAI_IMAGE_TOO_LARGE', 413)
  }
  return bytes
}

async function download(url: string, fetchFn: typeof fetch): Promise<Buffer> {
  let response: Response
  try {
    const target = new URL(url)
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
      throw new TypeError('Unsupported image URL')
    }
    response = await fetchFn(target, { redirect: 'error' })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'AbortError') throw cause
    throw new WeilaiError('Could not download the image returned by WeiLai.', 'WEILAI_IMAGE_DOWNLOAD', 502, { cause })
  }
  if (!response.ok || response.body === null) {
    await response.body?.cancel()
    throw new WeilaiError('Could not download the image returned by WeiLai.', 'WEILAI_IMAGE_DOWNLOAD', 502)
  }
  return readWeilaiResponseBytes(response, WEILAI_IMAGE_MAX_BYTES)
}

function imageResult(outputDir: string, filename: string, revisedPrompt?: string): WeilaiImageGenerationResult {
  return { filename, filePath: join(outputDir, filename), previewUrl: `${WEILAI_API_PREFIX}/images/${filename}`, revisedPrompt }
}

async function discardFile(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch (_unlinkFailed) {
    // The file is absent from the history index, so any residue stays outside history.
  }
}

async function writePrivateFile(path: string, data: Buffer | string): Promise<void> {
  const file = await open(path, 'wx', 0o600)
  try {
    try {
      await file.writeFile(data)
    } finally {
      await file.close()
    }
  } catch (cause) {
    await discardFile(path)
    throw cause
  }
}

async function saveImage(
  image: z.infer<typeof imageSchema>, outputDir: string, fetchFn: typeof fetch,
): Promise<WeilaiImageGenerationResult> {
  let bytes: Buffer
  if (image.b64_json) bytes = decodeBase64(image.b64_json, 502)
  else if (image.url) bytes = await download(image.url, fetchFn)
  else throw new WeilaiError('WeiLai returned no image data.', 'WEILAI_IMAGE_DATA', 502)
  const png = await sharp(bytes).png().toBuffer().catch((cause: unknown) => {
    throw new WeilaiError('WeiLai returned an unreadable image.', 'WEILAI_IMAGE_DATA', 502, { cause })
  })
  if (png.length > WEILAI_IMAGE_MAX_BYTES) {
    throw new WeilaiError('The WeiLai PNG exceeds the byte limit.', 'WEILAI_IMAGE_TOO_LARGE', 413)
  }
  const result = imageResult(outputDir, `${randomUUID()}.png`, image.revised_prompt ?? undefined)
  await writePrivateFile(result.filePath, png)
  return result
}

async function readHistory(outputDir: string): Promise<HistoryRecord[]> {
  let value: unknown
  try {
    value = JSON.parse(await readFile(join(outputDir, 'history.json'), 'utf8'))
  } catch (cause) {
    if (cause instanceof SyntaxError) return []
    if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') return []
    throw new WeilaiError('Could not read WeiLai image history. Check the output directory.', 'WEILAI_IMAGE_HISTORY_READ', 500, { cause })
  }
  const parsed = historySchema.safeParse(value)
  return parsed.data ?? []
}

async function writeHistory(outputDir: string, entries: HistoryRecord[]): Promise<void> {
  const path = join(outputDir, 'history.json')
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writePrivateFile(temporary, `${JSON.stringify(entries)}\n`)
    try {
      await rename(temporary, path)
    } catch (cause) {
      await discardFile(temporary)
      throw cause
    }
  } catch (cause) {
    throw new WeilaiError('Could not save WeiLai image history. Check the output directory.', 'WEILAI_IMAGE_HISTORY_WRITE', 500, { cause })
  }
}

async function updateHistory<T>(outputDir: string, update: () => Promise<T>): Promise<T> {
  const key = resolve(outputDir)
  const next = (historyWrites.get(key) ?? Promise.resolve()).then(update)
  const settled = next.then(() => {}, () => {})
  historyWrites.set(key, settled)
  try {
    return await next
  } finally {
    if (historyWrites.get(key) === settled) historyWrites.delete(key)
  }
}

function newestFirst(left: HistoryRecord, right: HistoryRecord): number {
  return right.createdAt - left.createdAt
}

/**
 * List the latest saved images that still have regular PNG files.
 * @param outputDir - Host directory containing the private history index and PNGs.
 * @returns newest entries first, or an empty list when the index is missing or corrupt.
 * @throws WeilaiError on other index read failures.
 */
export async function listWeilaiImageHistory(outputDir: string): Promise<WeilaiImageHistoryEntry[]> {
  const entries = (await readHistory(outputDir)).sort(newestFirst)
  const items = await Promise.all(entries.map(async (entry) => {
    const result = imageResult(outputDir, entry.filename, entry.revisedPrompt)
    const info = await lstat(result.filePath).catch(() => undefined)
    if (info?.isFile()) return { ...entry, ...result }
    return undefined
  }))
  return items.filter(item => item !== undefined).slice(0, historyLimit)
}

/**
 * Remove an indexed image and attempt to unlink its PNG.
 * @param outputDir - Host directory containing the private history index and PNGs.
 * @param filename - canonical UUID PNG basename.
 * @returns whether the history entry was removed.
 * @throws WeilaiError when the history index cannot be accessed or replaced.
 */
export async function deleteWeilaiImageHistoryEntry(outputDir: string, filename: string): Promise<boolean> {
  if (!WEILAI_IMAGE_FILENAME.test(filename)) return false
  return updateHistory(outputDir, async () => {
    const history = await readHistory(outputDir)
    const remaining = history.filter(entry => entry.filename !== filename)
    if (remaining.length === history.length) return false
    await writeHistory(outputDir, remaining)
    await discardFile(join(outputDir, filename))
    return true
  })
}

async function saveBatch(
  value: unknown, outputDir: string, fetchFn: typeof fetch,
  metadata: Pick<HistoryRecord, 'mode' | 'model' | 'prompt' | 'size' | 'aspectRatio' | 'quality'>,
): Promise<WeilaiImageBatchResult> {
  const parsed = resultSchema.safeParse(value)
  if (!parsed.success) throw new WeilaiError('WeiLai returned an invalid image response.', 'WEILAI_IMAGE_DATA', 502)
  const [firstImage, ...otherImages] = parsed.data.data
  const items: WeilaiImageGenerationResult[] = []
  try {
    await mkdir(outputDir, { recursive: true, mode: 0o700 })
    const first = await saveImage(firstImage, outputDir, fetchFn)
    items.push(first)
    for (const image of otherImages) items.push(await saveImage(image, outputDir, fetchFn))
    await updateHistory(outputDir, async () => {
      const history = await readHistory(outputDir)
      const createdAt = Date.now()
      const entries = items.map(({ filename, revisedPrompt }) => ({
        ...metadata, id: filename.slice(0, -'.png'.length), filename, revisedPrompt, createdAt,
      }))
      await writeHistory(outputDir, [...entries, ...history].sort(newestFirst).slice(0, historyLimit))
    })
    return { ...first, items }
  } catch (cause) {
    await Promise.all(items.map(item => discardFile(item.filePath)))
    if (cause instanceof WeilaiError || (cause instanceof Error && cause.name === 'AbortError')) throw cause
    throw new WeilaiError('Could not save the WeiLai images. Check the output directory.', 'WEILAI_IMAGE_WRITE', 500, { cause })
  }
}

async function sourceImage(source: string): Promise<{ blob: Blob; filename: string }> {
  const data = imageDataUrl.exec(source)
  let bytes: Buffer
  if (data?.[2] !== undefined) {
    bytes = decodeBase64(data[2], 400)
  } else if (source.startsWith('data:')) {
    throw new WeilaiError('Use a PNG, JPEG, or WebP base64 data URL.', 'WEILAI_IMAGE_INPUT', 400)
  } else {
    try {
      const file = await open(source, constants.O_RDONLY | constants.O_NONBLOCK)
      try {
        const info = await file.stat()
        if (!info.isFile() || info.size > WEILAI_IMAGE_MAX_BYTES) {
          throw new WeilaiError('Use a regular image file within the byte limit.', 'WEILAI_IMAGE_INPUT', 400)
        }
        bytes = Buffer.alloc(info.size)
        const { bytesRead } = await file.read(bytes, 0, info.size, 0)
        bytes = bytes.subarray(0, bytesRead)
      } finally {
        await file.close()
      }
    } catch (cause) {
      if (cause instanceof WeilaiError) throw cause
      throw new WeilaiError('Could not read the local image file.', 'WEILAI_IMAGE_INPUT', 400, { cause })
    }
  }

  const metadata = await sharp(bytes).metadata().catch((cause: unknown) => {
    throw new WeilaiError('The image input could not be decoded.', 'WEILAI_IMAGE_INPUT', 400, { cause })
  })
  const { format } = metadata
  if (format !== 'png' && format !== 'jpeg' && format !== 'webp') {
    throw new WeilaiError('Use a PNG, JPEG, or WebP image.', 'WEILAI_IMAGE_INPUT', 400)
  }
  return { blob: new Blob([Uint8Array.from(bytes)], { type: `image/${format}` }), filename: `image.${format}` }
}

/**
 * Generate images through the OpenAI-compatible WeiLai endpoint and index the saved PNGs.
 * @param config - current sign-in.
 * @param params - model, prompt, and optional image count, size, aspect ratio, and quality.
 * @param outputDir - Host directory that receives the PNGs and history index.
 * @param fetchFn - Fetch implementation for generation and any image download.
 * @returns every saved file and its owner-only preview, with the first result also at the top level.
 * @throws WeilaiError on request, image conversion, or storage failure. A failed batch adds no history entries.
 */
export async function generateWeilaiImage(
  config: WeilaiStoredConfig | null, params: WeilaiImageGenerationRequest, outputDir: string, fetchFn: typeof fetch = fetch,
): Promise<WeilaiImageBatchResult> {
  const { n, ...fields } = resolveImageFields(params)
  const value = await requestWeilaiJson(fetchFn, `${normalizeWeilaiBaseUrl(config?.baseUrl)}/v1/images/generations`, {
    method: 'POST',
    headers: { authorization: `Bearer ${resolveWeilaiImageKey(config)}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ...fields, n }),
  }, imageResponseLimit)
  return saveBatch(value, outputDir, fetchFn, { ...fields, mode: 'generate', aspectRatio: params.aspectRatio })
}

/**
 * Edit images through the OpenAI-compatible WeiLai endpoint and index the saved PNGs.
 * @param config - current sign-in.
 * @param params - model, prompt, and source with an optional mask, each a local file or base64 data URL.
 * @param outputDir - Host directory that receives the PNGs and history index.
 * @param fetchFn - Fetch implementation for editing and any image download.
 * @returns every saved file and its owner-only preview, with the first result also at the top level.
 * @throws WeilaiError on request, image conversion, or storage failure. A failed batch adds no history entries.
 */
export async function editWeilaiImage(
  config: WeilaiStoredConfig | null, params: WeilaiImageEditRequest, outputDir: string, fetchFn: typeof fetch = fetch,
): Promise<WeilaiImageBatchResult> {
  const apiKey = resolveWeilaiImageKey(config)
  const form = new FormData()
  const { image, mask, aspectRatio } = params
  const { n, ...fields } = resolveImageFields(params)
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) form.set(key, value)
  }
  if (params.n !== undefined) form.set('n', String(n))
  const source = await sourceImage(image)
  form.set('image', source.blob, source.filename)
  if (mask !== undefined) {
    const overlay = await sourceImage(mask)
    form.set('mask', overlay.blob, overlay.filename)
  }
  const value = await requestWeilaiJson(fetchFn, `${normalizeWeilaiBaseUrl(config?.baseUrl)}/v1/images/edits`, {
    method: 'POST', headers: { authorization: `Bearer ${apiKey}` }, body: form,
  }, imageResponseLimit)
  return saveBatch(value, outputDir, fetchFn, { ...fields, mode: 'edit', aspectRatio })
}
