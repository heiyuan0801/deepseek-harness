import { expect, it } from 'vitest'
import { en, zh } from '../src/client/locales.ts'

it('ships complete, nonempty dictionaries with the same interpolation parameters', () => {
  expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
  for (const key of Object.keys(en) as (keyof typeof en)[]) {
    expect(zh[key].trim()).not.toBe('')
    expect(en[key].trim()).not.toBe('')
    expect(zh[key].match(/\{\w+\}/g)?.sort()).toEqual(en[key].match(/\{\w+\}/g)?.sort())
  }
  expect(zh.signIn).toBe('登录 WeiLai.Chat')
  expect(en.navImage).toBe('Image studio')
})
