// The worker's side of the transform service: a `JestHost` that makes keys itself where it can (a
// recognised transformer's key needs no load) and asks the service to run the transformer, reading
// the result from the hosted store. It loads no transformer and calls none, unless the service says
// to (`run-here`), is gone (`unavailable`) or keeps it waiting past a budget: the host then does
// what `createJestHost` does, once, through `wrapLoad`, for the rest of the run.
import { performance } from 'node:perf_hooks'
import type {
  JestTransformer,
  SerializedTransformConfig,
  TransformRequest,
  TransformServiceClient,
  TransformServiceMode,
  TransformServiceReply,
  TransformServiceRequest,
} from '@provino/types'
import { createHostedStore, type HostedEntry, hostedKeyFor } from '../cache/hosted-store.ts'
import { TransformError } from '../errors.ts'
import { applyEnvDelta } from './effects.ts'
import {
  type AssembledHost,
  assembleJestHost,
  type CreateJestHostOptions,
  type HostedSource,
  type JestHost,
  loadUnknownRules,
} from './host.ts'
import { createKeyer, envDigest, type KeyedRule } from './keyer.ts'
import { loadRuleDetailed } from './load.ts'

/** @internal */
export interface RemoteJestHostOptions extends Pick<CreateJestHostOptions, 'wrapLoad' | 'stats'> {
  readonly client: TransformServiceClient
  /** The transform cache's directory, where the service puts what it made. */
  readonly hostedDir: string
  readonly cacheDir?: string | false
  /**
   * Whether to load, at creation, the rules whose transformers a synchronous load can't serve
   * (default true). The service's own record probe never falls back to a local host, so it says no.
   */
  readonly preloadAsync?: boolean
  /** Called once, with the reason, when the service is gone and the host has taken over. */
  readonly onUnavailable?: (reason: string) => void
  /**
   * How long, in milliseconds, a rule's requests may wait on the service in all before the host
   * takes the rule over and loads its transformer itself for the rest of the run, as it does when
   * the service says `run-here`. A wait is the time a request took beyond the work the service did
   * for it and the smallest transport cost seen so far, and time already counted for another
   * request in flight is not counted again. None (the default) never takes a rule over for waiting: a worker whose process may not
   * load the transformer a second time leaves it out.
   */
  readonly queueBudgetMs?: number
  /** The clock the waits are measured with, in milliseconds (default `performance.now`). */
  readonly now?: () => number
}

const ERROR_CLASSES: Readonly<Record<string, ErrorConstructor>> = {
  Error,
  TypeError,
  RangeError,
  SyntaxError,
  ReferenceError,
  EvalError,
  URIError,
}

/** What the transformer threw, as it threw it: its class where it is a built-in one, its name else. */
function rethrown(reply: Extract<TransformServiceReply, { kind: 'threw' }>): unknown {
  if (!reply.isError) return reply.message
  const name = reply.name ?? 'Error'
  const made = new (ERROR_CLASSES[name] ?? Error)(reply.message)
  made.name = name
  return made
}

function protocolError(reply: TransformServiceReply): Error {
  return new Error(
    `the transform service answered ${reply.kind} to a request that has no such reply`,
  )
}

function isPromise(value: unknown): value is Promise<unknown> {
  return typeof value === 'object' && value !== null && 'then' in value
}

function hostedSource(entry: HostedEntry, rule: KeyedRule): HostedSource {
  return {
    code: entry.code,
    map: entry.map,
    transformerCacheKey: entry.transformerCacheKey,
    canInstrument: entry.canInstrument,
    checksMockFactories: rule.checksMockFactories,
  }
}

/**
 * Makes the remote host for `config.rules`. When the setup has an unknown transformer it asks the
 * service for `ready` first: a load error rejects with the code and text `createJestHost` gives,
 * and what the loads wrote to `process.env` is replayed here.
 * @internal
 */
export async function createRemoteJestHost(
  config: SerializedTransformConfig,
  options: RemoteJestHostOptions,
): Promise<JestHost> {
  const { client } = options
  const keyer = createKeyer(config, { cacheDir: options.cacheDir })
  keyer.replayLoadEffects()
  const store = createHostedStore(options.hostedDir)
  const loaded = new Map<number, JestTransformer>()
  const service = keyer.fingerprint
  // The variables the keys read, and the digest of their values here, which every request carries.
  const envNames = keyer.envNames()
  const demoted = new Set<number>()
  // Per rule, the time its requests spent queued behind the service's other work, summed.
  const queued = new Map<number, number>()
  const budget = options.queueBudgetMs
  const now = options.now ?? (() => performance.now())
  // The smallest `wall − workMs` seen: the fixed cost of a round trip, which is not queueing.
  let floor = Number.POSITIVE_INFINITY
  // The end of the time already counted as waiting, so requests in flight together count it once.
  let creditedUntil = Number.NEGATIVE_INFINITY
  let gone = false
  let local: AssembledHost | null = null

  function localHost(): JestHost {
    local ??= assembleJestHost(keyer, loaded, options)
    return local.host
  }

  function markGone(reason: string): void {
    if (gone) return
    gone = true
    options.onUnavailable?.(reason)
  }

  /** Whether a rule's files are the worker's own to transform now. */
  function isLocal(rule: KeyedRule): boolean {
    return gone || demoted.has(rule.index)
  }

  function pick(request: TransformRequest): KeyedRule {
    const found = keyer.match(request.filename)
    if (found === null) {
      throw new TransformError(
        'TRANSFORM_UNSUPPORTED_FILE',
        `no Jest transformer handles ${request.filename}`,
      )
    }
    return found.rule
  }

  /** A reply that is a failure, thrown as the transformer's host throws it. */
  function raise(reply: TransformServiceReply): never {
    if (reply.kind === 'threw') throw rethrown(reply)
    if (reply.kind === 'error') throw new TransformError(reply.code, reply.message)
    throw protocolError(reply)
  }

  /**
   * What a reply that sends the call to the worker means: `run-here` demotes the rule,
   * `unavailable` ends the service. Returns `true` when the call goes local.
   */
  function goesLocal(reply: TransformServiceReply, rule: KeyedRule): boolean {
    if (reply.kind === 'run-here') {
      demoted.add(rule.index)
      return true
    }
    // This one file only: the service's environment differs, or it could not store its output.
    if (reply.kind === 'local') return true
    if (reply.kind === 'unavailable') {
      markGone(reply.reason)
      return true
    }
    return false
  }

  /**
   * Adds the wait of a request for `rule` that began at `startedAt` and demotes the rule once its
   * waits pass the budget. A wait is the round trip less the work the service says it did and less
   * the floor (the smallest such figure so far), and only time no other reply has been credited
   * for counts. The reply in hand is still used; the rule's next call is the first one made here.
   */
  function account(rule: KeyedRule, startedAt: number, reply: TransformServiceReply): void {
    if (budget === undefined || reply.workMs === undefined) return
    const end = now()
    const raw = Math.max(0, end - startedAt - reply.workMs)
    floor = Math.min(floor, raw)
    const credit = Math.min(raw - floor, Math.max(0, end - Math.max(startedAt, creditedUntil)))
    creditedUntil = Math.max(creditedUntil, end)
    const total = (queued.get(rule.index) ?? 0) + credit
    queued.set(rule.index, total)
    if (total > budget) demoted.add(rule.index)
  }

  /** `ask`, timed for the rule's queue budget (the clock is read only when there is one). */
  function askFor(rule: KeyedRule, request: TransformServiceRequest): TransformServiceReply {
    if (budget === undefined) return ask(request)
    const startedAt = now()
    const reply = ask(request)
    account(rule, startedAt, reply)
    return reply
  }

  /** `askFor` for an asynchronous call. */
  async function askForAsync(
    rule: KeyedRule,
    request: TransformServiceRequest,
  ): Promise<TransformServiceReply> {
    if (budget === undefined) return await client.request(request)
    const startedAt = now()
    const reply = await client.request(request)
    account(rule, startedAt, reply)
    return reply
  }

  function ask(request: TransformServiceRequest): TransformServiceReply {
    const reply = client.request(request)
    if (isPromise(reply)) {
      throw new Error('the transform service client answered a synchronous call with a promise')
    }
    return reply
  }

  function keyRequest(
    request: TransformRequest,
    mode: TransformServiceMode,
  ): TransformServiceRequest {
    return {
      kind: 'key',
      service,
      filename: request.filename,
      source: request.source,
      instrument: request.instrument,
      mode,
      env: envDigest(envNames),
    }
  }

  function transformRequest(
    request: TransformRequest,
    key: string | null,
    mode: TransformServiceMode,
  ): TransformServiceRequest {
    return {
      kind: 'transform',
      service,
      filename: request.filename,
      source: request.source,
      instrument: request.instrument,
      key,
      mode,
      env: envDigest(envNames),
    }
  }

  /**
   * The key a reply gives (`null` when the transformer has none and the content is the key), or
   * `undefined` when the call goes to the worker's own host.
   */
  function afterKey(reply: TransformServiceReply, rule: KeyedRule): string | null | undefined {
    if (reply.kind === 'key') return reply.key
    if (!goesLocal(reply, rule)) raise(reply)
    return undefined
  }

  /**
   * The hosted result a reply names, or `null` when the call goes to the worker's own host. A
   * `done` reply whose entry is missing means the service is not to be trusted.
   */
  function afterTransform(
    reply: TransformServiceReply,
    entryKey: string,
    rule: KeyedRule,
  ): HostedSource | null {
    if (reply.kind === 'done') {
      const entry = store.get(entryKey)
      if (entry !== undefined) return hostedSource(entry, rule)
      markGone('a transformed file was not in the hosted store')
      return null
    }
    if (!goesLocal(reply, rule)) raise(reply)
    return null
  }

  function entryKeyOf(request: TransformRequest, key: string | null, mode: TransformServiceMode) {
    return hostedKeyFor(service, {
      filename: request.filename,
      source: request.source,
      instrument: request.instrument,
      key,
      mode,
    })
  }

  if (keyer.rules.some((rule) => rule.recognised === null)) {
    const reply = ask({ kind: 'ready', service })
    if (reply.kind === 'ready') {
      for (const load of reply.loads) {
        if (!load.ok) throw new TransformError(load.code, load.message)
      }
      applyEnvDelta(reply.envDelta)
      // A transformer whose factory is async (or whose module can't be `require`d) can't be loaded
      // by the synchronous fallback later, so it is loaded now, by the asynchronous loader.
      for (const [index, load] of reply.loads.entries()) {
        const rule = keyer.rules[index]
        if (options.preloadAsync === false) break
        if (rule === undefined || !load.ok || load.async !== true) continue
        loaded.set(index, (await loadRuleDetailed(rule.rule)).transformer)
        if (options.stats !== undefined) options.stats.loads++
      }
    } else if (reply.kind === 'unavailable') {
      // Load as a worker without a service does, then go on locally.
      markGone(reply.reason)
      for (const load of await loadUnknownRules(keyer, loaded, options.stats)) {
        if (!load.ok) throw load.error
      }
    } else {
      raise(reply)
    }
  }

  return {
    handles: (filename) => keyer.match(filename) !== null,
    fingerprint: keyer.fingerprint,
    hoistedMarkers: keyer.hoistedMarkers,
    standInFor: (filename) => keyer.standInFor(filename),
    forget() {
      keyer.forget()
    },
    cacheKey(request) {
      const rule = pick(request)
      const own = keyer.ownKey(rule, request)
      if (own !== null) return own
      if (!isLocal(rule)) {
        const found = afterKey(askFor(rule, keyRequest(request, 'sync')), rule)
        if (found !== undefined) return found
      }
      return localHost().cacheKey(request)
    },
    async cacheKeyAsync(request) {
      const rule = pick(request)
      const own = keyer.ownKey(rule, request)
      if (own !== null) return own
      if (!isLocal(rule)) {
        const found = afterKey(await askForAsync(rule, keyRequest(request, 'async')), rule)
        if (found !== undefined) return found
      }
      return await localHost().cacheKeyAsync(request)
    },
    transform(request, key) {
      const rule = pick(request)
      if (!isLocal(rule)) {
        const entryKey = entryKeyOf(request, key, 'sync')
        const hit = store.get(entryKey)
        if (hit !== undefined) return hostedSource(hit, rule)
        const made = afterTransform(
          askFor(rule, transformRequest(request, key, 'sync')),
          entryKey,
          rule,
        )
        if (made !== null) return made
      }
      return localHost().transform(request, key)
    },
    async transformAsync(request, key) {
      const rule = pick(request)
      if (!isLocal(rule)) {
        const entryKey = entryKeyOf(request, key, 'async')
        const hit = store.get(entryKey)
        if (hit !== undefined) return hostedSource(hit, rule)
        const made = afterTransform(
          await askForAsync(rule, transformRequest(request, key, 'async')),
          entryKey,
          rule,
        )
        if (made !== null) return made
      }
      return await localHost().transformAsync(request, key)
    },
  }
}
