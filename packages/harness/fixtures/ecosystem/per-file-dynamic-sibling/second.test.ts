// The DOM reader first, so it loads alone and the package's entry is per file through it.
import { hasBody } from 'dom-reader'
import { agent, Plugin, resolve } from 'split-loader'

test('second: the package initialised its resolver', () => {
  expect(resolve('second')).toBe('resolved second')
  expect(Plugin.cache.ready).toBe(true)
})
test('second: the entry read the environment through the DOM reader', () => {
  expect(agent).toBe('jsdom')
  expect(hasBody).toBe(true)
})
