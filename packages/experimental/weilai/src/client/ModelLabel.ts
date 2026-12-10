/** Display group identity on WeiLai composer captions without repeating option headers. */
import type { ModelLabelOwner } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { WEILAI_ROUTE_PREFIX } from '../types.ts'

/** @param props - model, provider, and composer placement. @returns the visible label. */
export function ModelLabel({ provider, model, placement }: Pick<ModelLabelOwner, 'provider' | 'model' | 'placement'>): string {
  if (!provider.id.startsWith(WEILAI_ROUTE_PREFIX)) return model.name
  return placement === 'option' ? model.id : `${provider.name} - ${model.id}`
}
