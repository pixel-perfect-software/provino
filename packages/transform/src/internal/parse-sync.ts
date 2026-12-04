// oxc-parser's `parseSync` on the real timers: raw transfer schedules its buffer cache's clearing
// through the global `setTimeout` and `clearTimeout`, and a test's fake timers must not see them.
// A lazy raw-transfer path that returned buffers outside this swap would schedule on the fakes.
import { parseSync as oxcParseSync } from 'oxc-parser'

const realSetTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout

/**
 * `oxc-parser`'s `parseSync`, with the real `setTimeout` and `clearTimeout` on the global while
 * it runs.
 * @internal
 */
export const parseSync: typeof oxcParseSync = (...args) => {
  const set = globalThis.setTimeout
  const clear = globalThis.clearTimeout
  if (set === realSetTimeout && clear === realClearTimeout) return oxcParseSync(...args)
  globalThis.setTimeout = realSetTimeout
  globalThis.clearTimeout = realClearTimeout
  try {
    return oxcParseSync(...args)
  } finally {
    globalThis.setTimeout = set
    globalThis.clearTimeout = clear
  }
}
