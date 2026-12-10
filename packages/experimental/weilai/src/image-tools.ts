/** Model-facing WeiLai image generation and editing. */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { editWeilaiImage, generateWeilaiImage } from './image-service.ts'
import type { WeilaiImageGenerationResult, WeilaiStoredConfig } from './types.ts'

const imageParameters = {
  model: { type: 'string', required: true, description: 'An image model ID, such as gpt-image-2.5-flare.' },
  prompt: { type: 'string', required: true, description: 'The image to create or the edits to make.' },
  size: { type: 'string', description: 'Image size supported by the selected model.' },
  quality: { type: 'string', description: 'Image quality supported by the selected model.' },
} as const

const imageOutput = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      filePath: { type: 'string', required: true },
      filename: { type: 'string', required: true },
      previewUrl: { type: 'string', required: true },
      revisedPrompt: { type: 'string' },
    },
  },
  render: (_args: object, value: WeilaiImageGenerationResult): [{ type: 'text'; text: string }] => [
    { type: 'text', text: `Saved image to ${value.filePath}` },
  ],
} as const

function validatePrompt(args: { model: string; prompt: string }): void {
  if (!args.model.trim() || !args.prompt.trim()) throw new ToolArgsError(['model and prompt must be non-empty strings'])
}

function callFetch(fetchFn: typeof fetch, signal: AbortSignal): typeof fetch {
  return (input, init) => fetchFn(input, { ...init, signal })
}

/**
 * Register both image tools in the plugin's scope. The tool results record the saved file path.
 * @param ctx - plugin context with the tools registry.
 * @param getConfig - read sign-in state at the start of a tool call.
 * @param outputDir - private Host directory for generated images.
 * @param fetchFn - Fetch implementation shared with the Host plugin.
 */
export function registerWeilaiImageTools(
  ctx: Context, getConfig: () => WeilaiStoredConfig | null, outputDir: string, fetchFn: typeof fetch = fetch,
): void {
  ctx.tools.register(defineTool({
    name: 'weilai_generate_image',
    environment: 'independent',
    description: 'Generate an image and save the PNG to a local file.',
    parameters: imageParameters,
    output: imageOutput,
    async execute(args, exec) {
      validatePrompt(args)
      const { items: _items, revisedPrompt, ...file } = await generateWeilaiImage(
        getConfig(), args, outputDir, callFetch(fetchFn, exec.signal),
      )
      return revisedPrompt === undefined ? file : { ...file, revisedPrompt }
    },
    presentCall: args => ({ card: 'generic', title: 'Generate image', kind: 'other', rawInput: args.prompt }),
  }))

  ctx.tools.register(defineTool({
    name: 'weilai_edit_image',
    environment: 'independent',
    description: 'Edit a local or base64 image and save the result as a PNG.',
    parameters: {
      ...imageParameters,
      image: { type: 'string', required: true, description: 'Local image file path or base64 data URL.' },
      mask: { type: 'string', description: 'Optional local mask file path or base64 data URL.' },
    },
    output: imageOutput,
    async execute(args, exec) {
      validatePrompt(args)
      if (!args.image.trim() || args.mask?.trim() === '') throw new ToolArgsError(['image and any mask must be non-empty strings'])
      const { items: _items, revisedPrompt, ...file } = await editWeilaiImage(getConfig(), args, outputDir, callFetch(fetchFn, exec.signal))
      return revisedPrompt === undefined ? file : { ...file, revisedPrompt }
    },
    presentCall: args => ({ card: 'generic', title: 'Edit image', kind: 'other', rawInput: args.prompt }),
  }))
}
