// What a Jest transformer writes to `Error` stays out of the test's realm. Jest loads and calls
// transformers in its worker's own realm and runs the test in the environment's, and jest-runner
// installs its own stack formatter in its realm after each file's setup files. So, as Jest 30.5.2
// shows (`module/transformer-stack-formatter`): a formatter a transformer sets as it loads (an old
// compiler's, whose header keeps a Node error's `[ERR_X]` and which maps every frame through its own
// last map) never reaches a test; one it sets at a transform after that install (Babel's, at its
// first transform) does reach that file's errors, since the test's realm has no formatter of its
// own and Node formats with the worker's; and `Error.stackTraceLimit` written at any point never
// reaches the test, whose realm has its own. Here the worker and the test share one realm, so the
// worker's loader keeps the formatter as it was across a transformer's load, and the limit as it
// was across every call into one. The coordinator's loader (a global setup) is Jest's own process,
// where nothing is kept apart, so it takes neither.
import type { JestHost } from '@provino/transform'

type ErrorKey = 'prepareStackTrace' | 'stackTraceLimit'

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

/** Puts `Error[key]` back as it is now, when what is there by then is another property. */
function keeping(key: ErrorKey): () => void {
  const before = Object.getOwnPropertyDescriptor(Error, key)
  return () => {
    if (sameDescriptor(before, Object.getOwnPropertyDescriptor(Error, key))) return
    if (before === undefined) Reflect.deleteProperty(Error, key)
    else Object.defineProperty(Error, key, before)
  }
}

function keepingLimit<T>(call: () => T): T {
  const restore = keeping('stackTraceLimit')
  try {
    return call()
  } finally {
    restore()
  }
}

async function keepingLimitAsync<T>(call: () => Promise<T>): Promise<T> {
  const restore = keeping('stackTraceLimit')
  try {
    return await call()
  } finally {
    restore()
  }
}

/** `host` with `Error.stackTraceLimit` kept as it was across every call into a transformer. */
function keepingHost(host: JestHost): JestHost {
  return {
    handles: (filename) => host.handles(filename),
    transform: (request, cacheKey) => keepingLimit(() => host.transform(request, cacheKey)),
    transformAsync: (request, cacheKey) =>
      keepingLimitAsync(() => host.transformAsync(request, cacheKey)),
    cacheKey: (request) => keepingLimit(() => host.cacheKey(request)),
    cacheKeyAsync: (request) => keepingLimitAsync(() => host.cacheKeyAsync(request)),
    fingerprint: host.fingerprint,
    hoistedMarkers: host.hoistedMarkers,
  }
}

/**
 * The Jest transformer host `load` makes, loaded as Jest's worker loads its transformers: the
 * `Error.prepareStackTrace` and `Error.stackTraceLimit` the transformers wrote as they loaded (and
 * in `createTransformer`) are put back as they were, and the limit is kept across every later call.
 */
export async function outsideTestRealm(load: () => Promise<JestHost>): Promise<JestHost> {
  const restoreFormatter = keeping('prepareStackTrace')
  const restoreLimit = keeping('stackTraceLimit')
  try {
    return keepingHost(await load())
  } finally {
    restoreFormatter()
    restoreLimit()
  }
}
