import { greeting } from 'virtual:fixture-greeting'
import { aliased } from 'fixture-alias'
import { expect, test, vi } from 'vitest'

vi.mock('virtual:fixture-greeting', () => ({ greeting: 'a mocked virtual module' }))
vi.mock('fixture-alias', () => ({ aliased: 'a mocked plugin alias' }))

test(`a mock of a virtual module: ${greeting}`, () => {
  expect(greeting).toBe('a mocked virtual module')
})

test(`a mock of a plugin alias: ${aliased}`, () => {
  expect(aliased).toBe('a mocked plugin alias')
})
