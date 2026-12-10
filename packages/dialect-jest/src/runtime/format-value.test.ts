// `formatValue` (`core.formatValue`) at the realm tier: jest-circus prints a `done` reason or a
// returned value with the pretty-format it loads in the test's context, whose `isWindow` reads that
// context's `window`, so the file's window prints as `[Window]` (here by its constructor's name).
import { createContext, runInContext } from 'node:vm'
import { afterEach, expect, it } from 'provino'
import { formatValue } from './format-value.ts'
import { useFileRealm } from './vendor/file-realm.ts'

/** A file's context, as the realm tier gives one, with a window that is its own global. */
function contextGlobal(): typeof globalThis {
  const context = createContext()
  return runInContext('globalThis.window = globalThis; globalThis', context) as typeof globalThis
}

afterEach(() => {
  useFileRealm({})
})

it("prints the file's window by its constructor's name at the realm tier, nested too", () => {
  const realm = contextGlobal()
  useFileRealm({ fileRealm: () => realm })
  expect(formatValue(realm)).toBe('[Object]')
  expect(formatValue({ view: realm })).toBe('Object {\n  "view": [Object],\n}')
})

it('prints as pretty-format three levels deep off the realm tier', () => {
  useFileRealm({ fileRealm: () => null })
  expect(formatValue({ a: { b: { c: { d: 1 } } } })).toBe(
    'Object {\n  "a": Object {\n    "b": Object {\n      "c": [Object],\n    },\n  },\n}',
  )
})
