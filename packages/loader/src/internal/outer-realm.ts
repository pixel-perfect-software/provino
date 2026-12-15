// What a Jest transformer writes to `Error` stays where Jest keeps it. Jest loads and calls
// transformers in its own realm (a worker's, or its main process for a global setup and the tests
// in band) and runs each test in the environment's, and jest-runner installs its own stack formatter
// in its realm for each file, after the file's setup files, whenever the formatter there differs
// (`@jest/source-map`'s `install`). So, as Jest 30.5.2 shows (`module/transformer-stack-formatter*`):
// a formatter a transformer sets as it loads (an old compiler's, whose header keeps a Node error's
// `[ERR_X]` and which maps every frame through its own last map), in its factory, or while a global
// setup or a project environment loads it never reaches a test; one it sets at a transform after
// that install (Babel's, at its first transform) reaches that file's errors and no later file's,
// since the test's realm has no formatter of its own and Node formats with the runner realm's; and
// `Error.stackTraceLimit` written at any point never reaches the test, whose realm has its own.
//
// Here the runner and the test share one realm. A test realm's load (the worker's project loader,
// a worker's environment loader) puts back the formatter and the limit as they were before it, and
// before any earlier load in the runner's realm (a global setup's, in the same process) that is
// still what wrote them; a call into a transformer keeps the limit as it was; and a formatter written
// at a transform is noted, so the worker puts its own back at the next file
// (`resetTransformerStackFormatter`). A load in the runner's realm (the coordinator's loader) changes
// nothing, as Jest's own process keeps what a transformer wrote; it notes what it wrote instead. The
// notes live on `Error` under a registered symbol, so every copy of this module in the process
// shares them.
import type { JestHost } from '@provino/transform'

type ErrorKey = 'prepareStackTrace' | 'stackTraceLimit'

const KEYS: readonly ErrorKey[] = ['prepareStackTrace', 'stackTraceLimit']

/** A property of `Error` as found: its descriptor, and the value it reads (an accessor's too). */
interface Saved {
  readonly descriptor: PropertyDescriptor | undefined
  readonly value: unknown
}

/** A runner realm's load that changed a property: as it was before, and as the load left it. */
interface RunnerWrite {
  readonly key: ErrorKey
  readonly before: Saved
  readonly after: Saved
}

interface Notes {
  readonly runnerWrites: RunnerWrite[]
  /** The formatters a transformer wrote: none of them outlives the file it was written in. */
  readonly formatters: WeakSet<object>
}

const NOTES = Symbol.for('provino.transformerErrorWrites')

function isNotes(value: unknown): value is Notes {
  return typeof value === 'object' && value !== null && 'runnerWrites' in value
}

function notes(): Notes {
  const found: unknown = Reflect.get(Error, NOTES)
  if (isNotes(found)) return found
  const made: Notes = { runnerWrites: [], formatters: new WeakSet() }
  Object.defineProperty(Error, NOTES, { value: made, configurable: true })
  return made
}

function save(key: ErrorKey): Saved {
  return { descriptor: Object.getOwnPropertyDescriptor(Error, key), value: Reflect.get(Error, key) }
}

function sameDescriptor(
  a: PropertyDescriptor | undefined,
  b: PropertyDescriptor | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b
  return (
    Object.is(a.value, b.value) &&
    a.get === b.get &&
    a.set === b.set &&
    a.writable === b.writable &&
    a.enumerable === b.enumerable &&
    a.configurable === b.configurable
  )
}

function same(a: Saved, b: Saved): boolean {
  return sameDescriptor(a.descriptor, b.descriptor) && Object.is(a.value, b.value)
}

/**
 * Puts `Error[key]` back as `saved` holds it. The descriptor first; then the value, because an
 * accessor (the worker's source-mapped formatter) keeps its descriptor and takes a write in its
 * setter, so only the value it reads shows the write.
 */
function restore(key: ErrorKey, saved: Saved): void {
  const now = save(key)
  if (same(saved, now)) return
  if (!sameDescriptor(saved.descriptor, now.descriptor)) {
    if (saved.descriptor === undefined) Reflect.deleteProperty(Error, key)
    else Object.defineProperty(Error, key, saved.descriptor)
  }
  if (saved.descriptor !== undefined && !Object.is(Reflect.get(Error, key), saved.value)) {
    Reflect.set(Error, key, saved.value)
  }
}

/** Notes a formatter value a transformer wrote, so the worker drops it at the next file. */
function noteFormatter(before: unknown): void {
  const after: unknown = Error.prepareStackTrace
  if (!Object.is(after, before) && typeof after === 'function') notes().formatters.add(after)
}

function keepingLimit<T>(call: () => T): T {
  const limit = save('stackTraceLimit')
  const formatter: unknown = Error.prepareStackTrace
  try {
    return call()
  } finally {
    restore('stackTraceLimit', limit)
    noteFormatter(formatter)
  }
}

async function keepingLimitAsync<T>(call: () => Promise<T>): Promise<T> {
  const limit = save('stackTraceLimit')
  const formatter: unknown = Error.prepareStackTrace
  try {
    return await call()
  } finally {
    restore('stackTraceLimit', limit)
    noteFormatter(formatter)
  }
}

/** `host` with `Error.stackTraceLimit` kept, and a formatter written noted, across every call. */
function keepingHost(host: JestHost): JestHost {
  return {
    handles: (filename) => host.handles(filename),
    transform: (request, cacheKey) => keepingLimit(() => host.transform(request, cacheKey)),
    transformAsync: (request, cacheKey) =>
      keepingLimitAsync(() => host.transformAsync(request, cacheKey)),
    cacheKey: (request) => keepingLimit(() => host.cacheKey(request)),
    cacheKeyAsync: (request) => keepingLimitAsync(() => host.cacheKeyAsync(request)),
    // Compiling for a stand-in loads no transformer, so there is nothing of `Error` to keep.
    standInFor: (filename) => host.standInFor?.(filename) ?? null,
    fingerprint: host.fingerprint,
    hoistedMarkers: host.hoistedMarkers,
    forget: (paths) => host.forget(paths),
  }
}

/**
 * Undoes what earlier runner realm loads wrote and nothing changed since (the latest first), and
 * forgets them all: after this, what they wrote is either gone or overwritten.
 */
function undoRunnerWrites(): void {
  const { runnerWrites } = notes()
  for (let index = runnerWrites.length - 1; index >= 0; index--) {
    const write = runnerWrites[index]
    if (write !== undefined && same(save(write.key), write.after)) restore(write.key, write.before)
  }
  runnerWrites.length = 0
}

/**
 * The Jest transformer host `load` makes, loaded for the test's realm: the
 * `Error.prepareStackTrace` and `Error.stackTraceLimit` the transformers wrote as they loaded (and
 * in `createTransformer`) are put back as they were, so is what a runner realm's load in this
 * process wrote and nothing changed since, and the limit is kept across every later call.
 */
export async function outsideTestRealm(load: () => Promise<JestHost>): Promise<JestHost> {
  const before = KEYS.map(save)
  try {
    return keepingHost(await load())
  } finally {
    putBack(before)
  }
}

function putBack(before: readonly Saved[]): void {
  KEYS.forEach((key, index) => {
    const saved = before[index]
    if (saved !== undefined) restore(key, saved)
  })
  undoRunnerWrites()
}

/**
 * The synchronous load of one transformer, made at the first file that misses (the host's
 * `wrapLoad`) when the host is for the test's realm: what the transformer wrote to `Error` as it
 * loaded is put back as it was, exactly as `outsideTestRealm` does for the loads it wraps.
 */
export function outsideTestRealmLoad<T>(load: () => T): T {
  const before = KEYS.map(save)
  try {
    return load()
  } finally {
    putBack(before)
  }
}

/**
 * The Jest transformer host `load` makes, loaded for the runner's own realm (a global setup's): it
 * changes nothing, and notes what the transformers wrote as they loaded, which a later load for the
 * test's realm puts back.
 */
export async function inRunnerRealm(load: () => Promise<JestHost>): Promise<JestHost> {
  const before = KEYS.map(save)
  try {
    return await load()
  } finally {
    noteRunnerWrites(before)
  }
}

function noteRunnerWrites(before: readonly Saved[]): void {
  KEYS.forEach((key, index) => {
    const saved = before[index]
    const after = save(key)
    if (saved === undefined || same(saved, after)) return
    notes().runnerWrites.push({ key, before: saved, after })
    if (key === 'prepareStackTrace' && typeof after.value === 'function') {
      notes().formatters.add(after.value)
    }
  })
}

/**
 * The synchronous load of one transformer for the runner's own realm: nothing changes, and what it
 * wrote is noted, as `inRunnerRealm` does.
 */
export function inRunnerRealmLoad<T>(load: () => T): T {
  const before = KEYS.map(save)
  try {
    return load()
  } finally {
    noteRunnerWrites(before)
  }
}

// B31: the worker calls it after each file's `setupFiles`, where jest-runner installs its own.
/**
 * Puts `installed` (the worker's own stack formatter) back as `Error.prepareStackTrace` when the
 * formatter there is one a Jest transformer wrote, as Jest's runner installs its own for each file
 * after the file's setup files. A formatter a setup file or a test wrote itself stays.
 * @public
 */
export function resetTransformerStackFormatter(installed: unknown): void {
  const current: unknown = Error.prepareStackTrace
  if (typeof current !== 'function' || Object.is(current, installed)) return
  if (notes().formatters.has(current)) Reflect.set(Error, 'prepareStackTrace', installed)
}
