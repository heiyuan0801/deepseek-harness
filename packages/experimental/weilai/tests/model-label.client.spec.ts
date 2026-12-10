import { expect, it } from 'vitest'
import { ModelLabel } from '../src/client/ModelLabel.ts'

const provider = { id: 'weilai-key-12', name: 'DEEPSEEK自部署' }
const model = { id: 'deepseek-v4.1-flash', name: 'DeepSeek Flash' }

it.each(['trigger', 'menu'] as const)('shows the group and model identifier in the %s', (placement) => {
  expect(ModelLabel({ provider, model, placement })).toBe('DEEPSEEK自部署 - deepseek-v4.1-flash')
})

it('keeps WeiLai option rows short beneath their group heading', () => {
  expect(ModelLabel({ provider, model, placement: 'option' })).toBe(model.id)
})

it.each(['trigger', 'menu', 'option'] as const)('keeps non-WeiLai names in the %s', (placement) => {
  expect(ModelLabel({ provider: { id: 'deepseek', name: 'DeepSeek' }, model, placement })).toBe(model.name)
})
