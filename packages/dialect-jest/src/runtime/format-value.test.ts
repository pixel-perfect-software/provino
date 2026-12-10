// `formatValue` (`core.formatValue`) at the realm tier: jest-circus prints a `done` reason or a
// returned value with the pretty-format it loads in the test's context, whose `isWindow` reads that
// context's `window`, so the file's window prints by its constructor's name. What the realm-aware
// `format` itself prints is `file-realm.test.ts`'s; this holds that `formatValue` goes through it.
import { afterEach, expect, it } from 'provino'
import { formatValue } from './format-value.ts'
import { contextGlobal } from './internal/test-support.ts'
import { useFileRealm } from './vendor/file-realm.ts'

afterEach(() => {
  useFileRealm({})
})

it("prints the stub context's window nested in a value as [Object], three levels deep at most", () => {
  const realm = contextGlobal()
  useFileRealm({ fileRealm: () => realm })
  expect(formatValue({ view: realm, a: { b: { c: { d: 1 } } } })).toBe(
    'Object {\n  "a": Object {\n    "b": Object {\n      "c": [Object],\n    },\n  },\n  "view": [Object],\n}',
  )
})
