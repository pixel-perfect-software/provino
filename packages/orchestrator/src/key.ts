// The pool's reuse test (Track 9 §Pool 2): a warm worker takes the next file only when everything
// that makes a worker what it is matches.
import { hash } from 'node:crypto'
import type { IsolationTier, JsonValue, PoolKind, WorkerKey } from '@provino/types'

/** JSON with every object's keys sorted, so the same data always gives the same text. */
export function stableJson(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value))
    return `[${value.map((item) => stableJson(item as JsonValue)).join(',')}]`
  const record = value as { readonly [key: string]: JsonValue | undefined }
  const entries = Object.keys(record)
    .sort()
    .flatMap((key) => {
      const item = record[key]
      // `JSON.stringify` drops a key whose value is `undefined`; so does this.
      return item === undefined ? [] : [`${JSON.stringify(key)}:${stableJson(item)}`]
    })
  return `{${entries.join(',')}}`
}

/** A SHA-1 over `value`'s stable JSON, in hex. Identity, not security. */
export function hashOf(value: JsonValue): string {
  return hash('sha1', stableJson(value))
}

/**
 * What a worker is started with, as far as reuse is concerned.
 * @public
 */
export interface WorkerKeyInput {
  readonly project: string
  readonly pool: PoolKind
  /** The isolation tier the worker starts at: the project's, or the higher one a file asks for (T2.11). */
  readonly isolation: IsolationTier
  /** The environment's name. */
  readonly environment: string
  /** The options the environment gets (`EnvironmentRef.options`). */
  readonly environmentOptions: { readonly [key: string]: JsonValue }
  /** The Node flags the worker runs with. */
  readonly execArgv: readonly string[]
  /** The environment variables set for the worker on top of the coordinator's. Default none. */
  readonly env?: { readonly [name: string]: string }
  /** The dialect whose runtime the worker boots, compared for equality only. Default none. */
  readonly dialect?: string
  /**
   * The project keeps workers of its own at the `realm` tier too: one that collects V8 coverage,
   * whose take is a whole process's (one profiler per process). Default `false`.
   */
  readonly ownWorkers?: boolean
}

/**
 * The key of a worker. Its three hashes are SHA-1s of stable JSON (object keys sorted), so two
 * option objects with the same entries in another order give the same key, and `execArgv`, an
 * ordered list, does not.
 *
 * At the `realm` tier the key leaves out the project and its environment: a file there has a
 * context and a `process` of its own, so one worker serves every project of its dialect, booting
 * each project's runtime on its first file. What still needs a process of its own stays (the pool,
 * the Node flags, the environment variables, the dialect). The rule is the tier's, whatever the
 * dialect; a file raised to `process` keeps its project, and so does a project that asks for
 * workers of its own (`ownWorkers`).
 * @public
 */
export function workerKeyOf(input: WorkerKeyInput): WorkerKey {
  // At `realm` one worker serves every project (Jest's one worker farm, D300).
  const shared = input.isolation === 'realm' && input.ownWorkers !== true
  return {
    ...(shared
      ? {}
      : {
          project: input.project,
          environment: input.environment,
          environmentOptionsHash: hashOf(input.environmentOptions),
        }),
    pool: input.pool,
    isolation: input.isolation,
    execArgvHash: hashOf([...input.execArgv]),
    envHash: hashOf(input.env ?? {}),
    ...(input.dialect === undefined ? {} : { dialect: input.dialect }),
  }
}

/**
 * Whether a worker started for `a` can take a file that wants `b`. A field absent from both (the
 * project and its environment, at the `realm` tier) matches.
 * @public
 */
export function sameWorkerKey(a: WorkerKey, b: WorkerKey): boolean {
  return (
    a.project === b.project &&
    a.pool === b.pool &&
    a.isolation === b.isolation &&
    a.environment === b.environment &&
    a.environmentOptionsHash === b.environmentOptionsHash &&
    a.execArgvHash === b.execArgvHash &&
    a.envHash === b.envHash &&
    a.dialect === b.dialect
  )
}

/** A string equal for exactly the keys `sameWorkerKey` calls the same, for a `Map`. */
export function workerKeyId(key: WorkerKey): string {
  return [
    optional(key.project),
    key.pool,
    key.isolation,
    optional(key.environment),
    optional(key.environmentOptionsHash),
    key.execArgvHash,
    key.envHash,
    optional(key.dialect),
  ].join('\0')
}

/** An optional field of the key's id: absent and the empty string stay apart. */
function optional(value: string | undefined): string {
  return value === undefined ? '-' : `+${value}`
}

/** `value` as JSON-like data: regular expressions as their text, sets as sorted lists, functions dropped. */
function plain(value: unknown): unknown {
  if (value instanceof RegExp) return value.toString()
  if (value instanceof Set) return [...value].map(String).sort()
  if (Array.isArray(value)) return value.map(plain)
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]))
  }
  return typeof value === 'function' ? undefined : value
}

/** A hash of a finished project config, by its content: equal for byte-identical configs, whatever their key order. */
export function configHash(config: unknown): string {
  return hashOf(plain(config) as JsonValue)
}
