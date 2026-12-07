// The DOM reader first, so it loads alone and the package's entry is per file through it.
import { hasBody } from 'dom-reader'
import { agent, Plugin, resolve } from 'split-loader'

test('first: the package initialised its resolver', () => {
  expect(resolve('first')).toBe('resolved first')
  expect(Plugin.cache.ready).toBe(true)
})
test('first: the entry read the environment through the DOM reader', () => {
  expect(agent).toBe('jsdom')
  expect(hasBody).toBe(true)
})
