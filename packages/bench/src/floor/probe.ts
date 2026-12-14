// The floor probe: a Node preload (`--import`) that records the waits in a suite's own code that no
// runner can shorten, the real timers and child processes the tests start. It is copied, as text,
// into a held tree's run directory and loaded there, so it imports Node's builtins only and never
// another file of this package. It installs itself when `PROVINO_BENCH_FLOOR_OUT` is set (the
// directory its events go to), in the main thread of the one process that set it first, so the
// children and worker threads a test starts never record.
//
// Only an event whose scheduling stack has a frame under one of the roots (`PROVINO_BENCH_FLOOR_ROOTS`,
// the subject's tree) and not under `node_modules` is recorded: the runner's own timers and a
// library's are not the tests' wait. Every error here under-counts, which only keeps D5's bar.

import { appendFileSync } from 'node:fs'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { isMainThread } from 'node:worker_threads'

/**
 * One wait: a `timer` that fired or a `child` process that ran, in epoch milliseconds.
 * @internal
 */
export interface FloorEvent {
  readonly kind: 'timer' | 'child'
  readonly start: number
  readonly end: number
}

/**
 * The module objects the probe patches, so a test can give it fakes.
 * @internal
 */
export interface ProbeTargets {
  /** `globalThis`: `setTimeout`, `setInterval` and their clear functions. */
  readonly globals: Record<string, unknown>
  /** `node:timers`. */
  readonly timers: Record<string, unknown>
  /** `node:timers/promises`. */
  readonly timersPromises: Record<string, unknown>
  /** `node:child_process`. */
  readonly childProcess: Record<string, unknown>
}

/**
 * What `installFloorProbe` takes.
 * @internal
 */
export interface FloorProbeOptions {
  readonly targets: ProbeTargets
  /** Epoch milliseconds. */
  readonly now: () => number
  /** A call counts only when its stack has a frame under one of these directories. */
  readonly roots: readonly string[]
  /** The current stack as text. Default: a fresh `Error`'s, with a deep limit. */
  readonly stack?: () => string
  /** The symbol `util.promisify` looks for. Default `util.promisify.custom`. */
  readonly promisifyCustom?: symbol
}

type Fn = (...args: never[]) => unknown

const LOCATION = /^(.*?):\d+:\d+$/

// The file of one stack line: `at fn (path:1:2)` or `at path:1:2`, a `file://` URL as a path.
function framePath(line: string): string | undefined {
  const text = line.trim().replace(/^at\s+/, '')
  const open = text.lastIndexOf('(')
  const inner = open >= 0 && text.endsWith(')') ? text.slice(open + 1, -1) : text
  const path = LOCATION.exec(inner)?.[1]
  if (path === undefined) return undefined
  return path.startsWith('file://') ? decodeURIComponent(path.slice('file://'.length)) : path
}

/** Whether a stack has a frame under a root and not under `node_modules`. */
function underRoots(stack: string, roots: readonly string[]): boolean {
  for (const line of stack.split('\n')) {
    const path = framePath(line)
    if (path === undefined || path.includes('/node_modules/')) continue
    if (roots.some((root) => path === root || path.startsWith(`${root}/`))) return true
  }
  return false
}

// Node's delay coercion: anything that is not a number from 1 to 2^31 - 1 becomes 1.
function coerceDelay(delay: unknown): number {
  const value = Number(delay)
  return value >= 1 && value <= 2 ** 31 - 1 ? value : 1
}

function defaultStack(): string {
  const limit = Error.stackTraceLimit
  Error.stackTraceLimit = 100
  try {
    return new Error().stack ?? ''
  } finally {
    Error.stackTraceLimit = limit
  }
}

// The wrapper's own properties from the original's (symbols such as `util.promisify.custom` too).
function copyOwn(from: Fn, to: Fn, skip: ReadonlySet<string | symbol>): void {
  for (const key of Reflect.ownKeys(from)) {
    if (skip.has(key) || key === 'length' || key === 'name' || key === 'prototype') continue
    const descriptor = Object.getOwnPropertyDescriptor(from, key)
    if (descriptor !== undefined) Object.defineProperty(to, key, descriptor)
  }
  Object.defineProperty(to, 'name', { value: (from as { name: string }).name, configurable: true })
}

/**
 * Wraps the timers, timer promises and child process functions in `options.targets` so each one
 * started from code under `options.roots` records its wait, and returns the list it fills.
 * @internal
 */
export function installFloorProbe(options: FloorProbeOptions): { readonly events: FloorEvent[] } {
  const { targets, now, roots } = options
  const stack = options.stack ?? defaultStack
  const custom = options.promisifyCustom ?? promisify.custom
  const events: FloorEvent[] = []
  // Set while an original runs, so a wrapper reached from inside another is not counted twice.
  let busy = false
  const record = (kind: FloorEvent['kind'], start: number, end: number): void => {
    events.push({ kind, start, end: Math.max(start, end) })
  }
  const counted = (): boolean => !busy && underRoots(stack(), roots)
  const call = (original: Fn, self: unknown, args: unknown[]): unknown => {
    const was = busy
    busy = true
    try {
      return Reflect.apply(original, self, args)
    } finally {
      busy = was
    }
  }

  // A callback timer: the wait is from the schedule to the fire, never past the delay. An interval
  // records one wait per fire, from the previous one.
  const wrapTimer = (original: Fn, repeating: boolean): Fn => {
    const wrapper = function (this: unknown, ...args: unknown[]): unknown {
      const [callback, delay, ...rest] = args
      if (typeof callback !== 'function' || !counted()) return call(original, this, args)
      const wait = coerceDelay(delay)
      let since = now()
      const wrapped = function (this: unknown, ...inner: unknown[]): unknown {
        const fired = now()
        record('timer', since, Math.min(fired, since + wait))
        if (repeating) since = fired
        return Reflect.apply(callback as Fn, this, inner)
      }
      return call(original, this, [wrapped, delay, ...rest])
    }
    copyOwn(original, wrapper, new Set([custom]))
    return wrapper
  }

  // `timers/promises`' `setTimeout`: one wait when it resolves. A rejection (an abort) records nothing.
  const wrapPromiseTimeout = (original: Fn): Fn => {
    const wrapper = function (this: unknown, ...args: unknown[]): unknown {
      if (!counted()) return call(original, this, args)
      const start = now()
      const wait = coerceDelay(args[0])
      const promise = call(original, this, args) as Promise<unknown>
      promise.then(
        () => record('timer', start, Math.min(now(), start + wait)),
        () => undefined,
      )
      return promise
    }
    copyOwn(original, wrapper, new Set())
    return wrapper
  }

  // `timers/promises`' `setInterval`: an async iterator; one wait per value.
  const wrapPromiseInterval = (original: Fn): Fn => {
    const wrapper = function (this: unknown, ...args: unknown[]): unknown {
      if (!counted()) return call(original, this, args)
      const wait = coerceDelay(args[0])
      const iterator = call(original, this, args) as AsyncIterable<unknown>
      return (async function* () {
        let since = now()
        for await (const value of iterator) {
          const fired = now()
          record('timer', since, Math.min(fired, since + wait))
          since = fired
          yield value
        }
      })()
    }
    copyOwn(original, wrapper, new Set())
    return wrapper
  }

  // A child process: from the call to its `exit` event.
  const wrapSpawn = (original: Fn): Fn => {
    const wrapper = function (this: unknown, ...args: unknown[]): unknown {
      if (!counted()) return call(original, this, args)
      const start = now()
      const child = call(original, this, args) as {
        once?: (event: string, listener: () => void) => unknown
      }
      child.once?.('exit', () => record('child', start, now()))
      return child
    }
    copyOwn(original, wrapper, new Set([custom]))
    return wrapper
  }

  // A synchronous child: from the call to its return, even when it throws.
  const wrapSync = (original: Fn): Fn => {
    const wrapper = function (this: unknown, ...args: unknown[]): unknown {
      if (!counted()) return call(original, this, args)
      const start = now()
      try {
        return call(original, this, args)
      } finally {
        record('child', start, now())
      }
    }
    copyOwn(original, wrapper, new Set())
    return wrapper
  }

  // The promisified `exec` and `execFile`: from the call to the promise settling.
  const wrapPromiseChild = (original: Fn): Fn => {
    const wrapper = function (this: unknown, ...args: unknown[]): unknown {
      if (!counted()) return call(original, this, args)
      const start = now()
      const promise = call(original, this, args) as Promise<unknown>
      const done = (): void => record('child', start, now())
      promise.then(done, done)
      return promise
    }
    copyOwn(original, wrapper, new Set())
    return wrapper
  }

  const patch = (
    target: Record<string, unknown>,
    name: string,
    make: (original: Fn) => Fn,
  ): Fn | undefined => {
    const original = target[name]
    if (typeof original !== 'function') return undefined
    const wrapped = make(original as Fn)
    target[name] = wrapped
    return wrapped
  }

  const promiseTimeout = patch(targets.timersPromises, 'setTimeout', wrapPromiseTimeout)
  const promiseInterval = patch(targets.timersPromises, 'setInterval', wrapPromiseInterval)
  for (const holder of [targets.globals, targets.timers]) {
    const timeout = patch(holder, 'setTimeout', (original) => wrapTimer(original, false))
    const interval = patch(holder, 'setInterval', (original) => wrapTimer(original, true))
    // `util.promisify(setTimeout)` must reach the wrapped promise versions.
    if (timeout !== undefined && promiseTimeout !== undefined) {
      Object.defineProperty(timeout, custom, { value: promiseTimeout, configurable: true })
    }
    if (interval !== undefined && promiseInterval !== undefined) {
      Object.defineProperty(interval, custom, { value: promiseInterval, configurable: true })
    }
  }
  for (const name of ['spawn', 'fork']) patch(targets.childProcess, name, wrapSpawn)
  for (const name of ['exec', 'execFile']) {
    const original = targets.childProcess[name]
    const wrapped = patch(targets.childProcess, name, wrapSpawn)
    // `util.promisify(exec)` reaches the original's own promise version, so wrap that one too.
    const promised =
      typeof original === 'function'
        ? (original as unknown as Record<symbol, unknown>)[custom]
        : undefined
    if (wrapped !== undefined && typeof promised === 'function') {
      Object.defineProperty(wrapped, custom, {
        value: wrapPromiseChild(promised as Fn),
        configurable: true,
      })
    }
  }
  for (const name of ['spawnSync', 'execSync', 'execFileSync']) {
    patch(targets.childProcess, name, wrapSync)
  }
  return { events }
}

/**
 * The probe's install on the real modules, for `env`'s variables; `undefined` when it does not
 * install (no output directory, not the main thread, or an owner already set).
 * @internal
 */
export function installFromEnv(
  env: NodeJS.ProcessEnv,
  pid: number,
): { readonly events: FloorEvent[]; readonly out: string } | undefined {
  const out = env.PROVINO_BENCH_FLOOR_OUT
  if (out === undefined || out === '' || !isMainThread) return undefined
  if (env.PROVINO_BENCH_FLOOR_OWNER !== undefined) return undefined
  env.PROVINO_BENCH_FLOOR_OWNER = String(pid)
  const load = createRequire(import.meta.url)
  const probe = installFloorProbe({
    targets: {
      globals: globalThis as unknown as Record<string, unknown>,
      timers: load('node:timers') as Record<string, unknown>,
      timersPromises: load('node:timers/promises') as Record<string, unknown>,
      childProcess: load('node:child_process') as Record<string, unknown>,
    },
    now: () => performance.timeOrigin + performance.now(),
    roots: (env.PROVINO_BENCH_FLOOR_ROOTS ?? '').split(delimiter).filter((root) => root !== ''),
  })
  // The ESM named imports of the builtins see the wrappers.
  syncBuiltinESMExports()
  return { events: probe.events, out }
}

/**
 * The events as JSON lines, one per event.
 * @internal
 */
export function eventLines(events: readonly FloorEvent[]): string {
  return events
    .map(
      (event) =>
        `${JSON.stringify({ k: event.kind === 'timer' ? 't' : 'c', s: event.start, e: event.end })}\n`,
    )
    .join('')
}

const installed = installFromEnv(process.env, process.pid)
if (installed !== undefined) {
  // One file even when no event was seen, so a run that was killed (no file) reads as no floor.
  process.on('exit', () => {
    appendFileSync(join(installed.out, 'events.jsonl'), eventLines(installed.events))
  })
}
