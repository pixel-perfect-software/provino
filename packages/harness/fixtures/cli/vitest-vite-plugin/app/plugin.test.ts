import { greeting } from 'virtual:fixture-greeting'
import { expect, test } from 'vitest'
import { marked } from './marked.ts'

declare const __FIXTURE_DEFINE__: string | undefined

const defined = typeof __FIXTURE_DEFINE__ === 'undefined' ? 'undefined' : __FIXTURE_DEFINE__

test(`a virtual module: ${greeting}`, () => {
  expect(greeting).toBe('hello from a virtual module')
})

test(`a transformed module: ${marked}`, () => {
  expect(marked).toBe('replaced by a plugin')
})

test(`a define: ${defined}`, () => {
  expect(defined).toBe('a defined value')
})
