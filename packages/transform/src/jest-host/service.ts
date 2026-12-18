// The transform service's core: the project's transformers, loaded once and called for any number
// of workers (a worker's remote host, `remote-host.ts`, asks through a client). It runs on one
// thread that owns the transformers; this file is the part that is plain functions over a request,
// so it is tested in process and the thread and its channels are a thin shell around it.
//
// A transformer's output goes to the hosted store (`cache/hosted-store.ts`) and the reply only says
// it is there. A rule whose transformer writes `Error.prepareStackTrace` while it transforms is
// demoted: in Jest that formatter reaches the file's errors, which only a transformer run in the
// worker's own realm reproduces, so every request for the rule is answered `run-here`.
import { performance } from 'node:perf_hooks'
import type {
  JestTransformer,
  SerializedTransformConfig,
  TransformRequest,
  TransformServiceLoad,
  TransformServiceReply,
  TransformServiceRequest,
} from '@provino/types'
import { createHostedStore, hostedKeyFor } from '../cache/hosted-store.ts'
import { TransformError, type TransformErrorCode } from '../errors.ts'
import { scanRequires } from '../internal/imports.ts'
import { envDeltaSince, snapshotEnv, watchFormatter } from './effects.ts'
import { assembleJestHost, type HostStats, type JestHost, loadUnknownRules } from './host.ts'
import { createKeyer, envDigest } from './keyer.ts'

/**
 * What a service did, for a test.
 * @internal
 */
export interface ServiceStats extends HostStats {
  /** Transformer calls that ran (an answer from the hosted store is not one). */
  transforms: number
}

/** @internal */
export interface HostServiceOptions {
  /** The transform cache's directory, where the hosted entries go. */
  readonly hostedDir: string
  /** Where import lists are kept, as for `createJestHost`; none, nothing is kept. */
  readonly cacheDir?: string | false
}

/** @internal */
export interface HostService {
  readonly fingerprint: string
  readonly stats: ServiceStats
  /** The host the service transforms with: its keys are the ones a worker's host makes. */
  readonly host: JestHost
  /** The error of the first unknown transformer that failed to load, if one did. */
  readonly loadError: Error | undefined
  /**
   * The specifiers the output of a `transform` request imports or requires, for the prefetch walk,
   * or `undefined` when its entry is not in the store. Read after the reply, from what the service
   * just made or from the store.
   */
  depsOf(
    request: Extract<TransformServiceRequest, { kind: 'transform' }>,
  ): readonly string[] | undefined
  /**
   * Whether the service transforms `filename`: a rule takes it, the rule is not demoted and Provino
   * does not compile it itself (a stand-in). The prefetch walk queues only such files.
   */
  takes(filename: string): boolean
  /**
   * The reply to `request`, or `null` for one that has none (`forget`). A `sync` request is
   * answered at once; an `async` one with a promise.
   */
  serve(
    request: TransformServiceRequest,
  ): TransformServiceReply | Promise<TransformServiceReply> | null
}

type ErrorCode = Extract<TransformServiceReply, { kind: 'error' }>['code']
const ERROR_CODES: ReadonlySet<TransformErrorCode> = new Set<ErrorCode>([
  'TRANSFORM_TRANSFORMER_LOAD_FAILED',
  'TRANSFORM_TRANSFORMER_INVALID',
  'TRANSFORM_UNSUPPORTED_FILE',
])

function isErrorCode(code: TransformErrorCode): code is ErrorCode {
  return ERROR_CODES.has(code)
}

/** The reply that reports `thrown`: a code of ours, or the class and message of what was thrown. */
function failure(thrown: unknown): TransformServiceReply {
  if (thrown instanceof TransformError && isErrorCode(thrown.code)) {
    return { kind: 'error', code: thrown.code, message: thrown.message }
  }
  if (thrown instanceof Error) {
    return { kind: 'threw', isError: true, name: thrown.name, message: thrown.message }
  }
  return { kind: 'threw', isError: false, name: null, message: String(thrown) }
}

function loadReply(
  load: Awaited<ReturnType<typeof loadUnknownRules>>[number],
): TransformServiceLoad {
  if (load.ok) return load.async === true ? { ok: true, async: true } : { ok: true }
  const { code } = load.error
  return {
    ok: false,
    code: code === 'TRANSFORM_TRANSFORMER_INVALID' ? code : 'TRANSFORM_TRANSFORMER_LOAD_FAILED',
    message: load.error.message,
  }
}

/**
 * Loads the setup's unknown transformers (a recognised one loads at its first transform, as in a
 * worker's host) and returns the service over them. A load that fails does not reject: the
 * `ready` reply carries it, and every other request answers with the same error.
 * @internal
 */
export async function createHostService(
  config: SerializedTransformConfig,
  options: HostServiceOptions,
): Promise<HostService> {
  const keyer = createKeyer(config, { cacheDir: options.cacheDir })
  keyer.replayLoadEffects()
  const stats: ServiceStats = { loads: 0, transforms: 0 }
  const loaded = new Map<number, JestTransformer>()
  const before = snapshotEnv()
  const loads = await loadUnknownRules(keyer, loaded, stats)
  const ready: TransformServiceReply = {
    kind: 'ready',
    loads: loads.map(loadReply),
    envDelta: envDeltaSince(before),
  }
  const failed = loads.find((load) => !load.ok)
  const { host, ruleIndexOf } = assembleJestHost(keyer, loaded, { stats })
  const store = createHostedStore(options.hostedDir)
  const demoted = new Set<number>()
  // The code of the entry written last, for the walk that follows its reply.
  let latest: { readonly key: string; readonly code: string } | undefined
  // The variables the keys read: a worker whose values differ from this thread's keys and
  // transforms its own file, so a file is never made under an environment its worker doesn't have.
  const envNames = keyer.envNames()
  const envDiffers = (request: { readonly env?: string }): boolean =>
    request.env !== undefined && request.env !== envDigest(envNames)

  function ruleOf(filename: string): number | TransformServiceReply {
    const index = ruleIndexOf(filename)
    if (index !== null) return index
    return {
      kind: 'error',
      code: 'TRANSFORM_UNSUPPORTED_FILE',
      message: `no Jest transformer handles ${filename}`,
    }
  }

  function asRequest(request: {
    filename: string
    source: string
    instrument: boolean
  }): TransformRequest {
    return {
      filename: request.filename,
      source: request.source,
      role: 'source',
      consumer: 'require',
      instrument: request.instrument,
    }
  }

  /** Whether the transform that just ran wrote a formatter the rule is not allowed to write. */
  function demoteIfWrote(wrote: () => boolean, index: number): boolean {
    if (!wrote()) return false
    if (keyer.rules[index]?.recognised?.recipe.transformWrites !== undefined) return false
    demoted.add(index)
    return true
  }

  /**
   * `reply` with the time the service spent since `started` (to 0.01 ms), for the worker to tell
   * its wait. The field goes onto the reply in place; `ready` and `unavailable` carry none.
   */
  function withWork(
    reply: TransformServiceReply | Promise<TransformServiceReply>,
    started: number,
  ): TransformServiceReply | Promise<TransformServiceReply> {
    if (reply instanceof Promise) return reply.then((settled) => withWork(settled, started))
    if (reply.kind === 'ready' || reply.kind === 'unavailable') return reply
    return Object.assign(reply, { workMs: Math.round((performance.now() - started) * 100) / 100 })
  }

  function key(request: Extract<TransformServiceRequest, { kind: 'key' }>) {
    const index = ruleOf(request.filename)
    if (typeof index !== 'number') return index
    if (demoted.has(index)) return { kind: 'run-here' } as const
    if (envDiffers(request)) return { kind: 'local' } as const
    const asked = asRequest(request)
    if (request.mode === 'async') {
      return host
        .cacheKeyAsync(asked)
        .then((found): TransformServiceReply => ({ kind: 'key', key: found }), failure)
    }
    try {
      return { kind: 'key', key: host.cacheKey(asked) } as const
    } catch (thrown) {
      return failure(thrown)
    }
  }

  function publish(
    entryKey: string,
    hosted: ReturnType<typeof host.transform>,
  ): TransformServiceReply {
    const written = store.set(entryKey, {
      code: hosted.code,
      map: hosted.map,
      canInstrument: hosted.canInstrument,
      transformerCacheKey: hosted.transformerCacheKey,
    })
    latest = { key: entryKey, code: hosted.code }
    // A write that failed is this file's only: the worker makes it, and the service stays.
    return written ? { kind: 'done' } : { kind: 'local' }
  }

  function transform(request: Extract<TransformServiceRequest, { kind: 'transform' }>) {
    const index = ruleOf(request.filename)
    if (typeof index !== 'number') return index
    if (demoted.has(index)) return { kind: 'run-here' } as const
    if (envDiffers(request)) return { kind: 'local' } as const
    const entryKey = hostedKeyFor(keyer.fingerprint, request)
    if (store.has(entryKey)) return { kind: 'done' } as const
    stats.transforms++
    const wrote = watchFormatter()
    const asked = asRequest(request)
    if (request.mode === 'async') {
      return host.transformAsync(asked, request.key).then(
        (hosted): TransformServiceReply =>
          demoteIfWrote(wrote, index) ? { kind: 'run-here' } : publish(entryKey, hosted),
        (thrown: unknown): TransformServiceReply =>
          demoteIfWrote(wrote, index) ? { kind: 'run-here' } : failure(thrown),
      )
    }
    try {
      const hosted = host.transform(asked, request.key)
      return demoteIfWrote(wrote, index)
        ? ({ kind: 'run-here' } as const)
        : publish(entryKey, hosted)
    } catch (thrown) {
      return demoteIfWrote(wrote, index) ? ({ kind: 'run-here' } as const) : failure(thrown)
    }
  }

  return {
    fingerprint: keyer.fingerprint,
    stats,
    host,
    loadError: failed !== undefined && !failed.ok ? failed.error : undefined,
    depsOf(request) {
      const entryKey = hostedKeyFor(keyer.fingerprint, request)
      const code = latest?.key === entryKey ? latest.code : store.get(entryKey)?.code
      return code === undefined ? undefined : scanRequires(request.filename, code)
    },
    takes(filename) {
      const index = ruleIndexOf(filename)
      return index !== null && !demoted.has(index) && keyer.standInFor(filename) === null
    },
    serve(request) {
      switch (request.kind) {
        case 'ready':
          return ready
        case 'forget':
          host.forget(request.paths)
          return null
        case 'key':
        case 'transform': {
          const started = performance.now()
          const reply =
            failed !== undefined && !failed.ok
              ? failure(failed.error)
              : request.kind === 'key'
                ? key(request)
                : transform(request)
          return withWork(reply, started)
        }
      }
    },
  }
}
