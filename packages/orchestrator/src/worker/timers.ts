// Timers taken once, at load: fake timers a test file installs later (on the globals or on
// `node:timers`) can't stall the worker's own flushes. The same goes for the worker's own
// `AbortController`, which a window environment replaces on the global.
import { performance } from 'node:perf_hooks'
import * as timers from 'node:timers'

/** The real `setImmediate`. */
export const nativeSetImmediate: typeof timers.setImmediate = timers.setImmediate
/** The real `setTimeout`. */
export const nativeSetTimeout: typeof timers.setTimeout = timers.setTimeout

/**
 * The worker's own clock: `node:perf_hooks`' `performance`, which a window populated onto the
 * global (jsdom's `performance`) can't replace.
 */
export const nativeNow: () => number = performance.now.bind(performance)

/**
 * Node's `AbortController`, taken at load. A window file's environment puts the window's own on the
 * global (the Jest adapter's jsdom does), and under isolation `none` that environment is still there
 * when the next file's `run` arrives, so a file's controller made from the global would hand core a
 * signal of the window's class, which core refuses.
 */
export const NativeAbortController: typeof AbortController = globalThis.AbortController

/** Resolves on the next macrotask, so every pending microtask has run first. */
export function nextMacrotask(): Promise<void> {
  return new Promise((resolve) => nativeSetImmediate(resolve))
}
