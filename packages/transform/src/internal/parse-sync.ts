// oxc-parser's `parseSync`, run on the timers this module found when it loaded. Raw transfer hands
// its buffer back to a cache and schedules the cache's clearing through the global `setTimeout` and
// `clearTimeout` as it parses (oxc-parser `src-js/raw-transfer/common.js` `returnBufferToCache`),
// and a worker transforms a file while a test's fake timers may be installed (`enableGlobally`
// installs them before `setupFilesAfterEnv` and the test file load; a test may `require` a
// module): the parse would schedule a timer the test's `getTimerCount` counts, record a call on a
// legacy `setTimeout` mock, or, under legacy timers in a window, call `unref` on the number it
// returns and throw. Comparing two globals is the whole cost when no fake is installed.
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
