// B29b (D223): the shared-state check of isolation `none`. Under `none` every file of a worker
// shares one module graph and one global, so what one file writes there (a key of the global, a
// patched built-in prototype, `process.env`, a value a shared user module exports) is what the
// next file starts with, and a test may pass or fail by file order. This warns when that happens.
//
// What is compared:
//   - the environment's global, and the built-ins a file can patch (`Object.prototype`,
//     `Array.prototype` and the other prototypes in `PROTOTYPES`, and `Math`, `JSON` and
//     `Reflect`): each own key's descriptor (string and symbol keys), taken at the file's `begin`
//     (one map per object) and compared at its `end`, so only a changed key makes anything;
//   - `process.env` (the worker's one copy under `none`): copied once at `begin`;
//   - each user module of the shared registry the file reached (the walk that feeds its `deps`
//     event; never a `node_modules` file, a setup file or a test file): one value per export (a
//     CommonJS module's `module.exports` too), and one level into an exported object (its own keys,
//     or a `Map`'s or `Set`'s size) when its identity is unchanged. A module's marks are kept from
//     the last file that reached it, or from when it finished evaluating
//     (`SharedModules.onEvaluated`), so a helper the file loads and then changes counts.
// The points: `begin`, after the file's setup files and before its test file loads (what a setup
// file writes is the same for every file, so it is no leak), and `end`, after the file's teardown.
//
// What counts as a leak: a value the file changed that is still as the file left it at the next
// file's `begin`. That is a write by file A that survives into file B's start, the sound
// approximation of "written by A and read by B": B may never read it (a warning that is not a
// failure in this order), and a write A undoes in its own `afterAll`, or that every file's setup
// file puts back, is never reported. A key that is absent and a key that holds `undefined` are the
// same (a file that sets a flag in `beforeAll` and puts `undefined` back in `afterAll`). A worker's
// last file is never reported, since no file starts with what it left.
//
// Not counted: a key a package writes on the global or a built-in as it first loads (a polyfill,
// `reflect-metadata`'s `Reflect.defineMetadata`): the shared registry opens a window around each
// external's first native `require` (`SharedModules.watchExternalLoads`, the same watcher shape
// as `Loader.watchExternalLoads`), and every key a window changed is left out for the worker.
// **Limit:** an external a file first `import`s natively (`interopDefault: 'node'`'s preload)
// opens no window (a `require` first would load a dual package's CommonJS copy beside its ES one),
// so such a write is charged to the file that loaded the package.
//
// Missed: a module-level `let` no export reads (a closure is invisible from outside), anything
// deeper than one level into an export (`store.a.b`), a global object mutated inside
// (`document.body`'s children, a global `Map`), a write through an accessor that keeps its own
// state (`process.exitCode`), a module the file changed without reaching it (through a callback a
// module it never loaded handed it), and `node_modules` packages (shared under every tier, so not
// `none`'s to report).
//
// What it never does: run user code or fail. A CommonJS module's exports are read by descriptor,
// never through a getter; an ES module's own bindings are the loader's getters, and what
// `export * from` added is compared by its getter, never called (it reads the other module's
// value, a CommonJS getter included); a Proxy is compared by identity and never looked into
// (`util.types.isProxy`). Every read is guarded, and an error the check meets anyway stops it for
// the worker with one `debug` note, sent as the next file begins.
//
// What the user sees: one `console` warning (`level: 'warn'`, no task, the D22 warning's shape),
// emitted as the next file begins, naming the file that wrote and the values; each value is named
// once per worker. It is never a failure.
//
// Cost: nothing outside `none` (the runner makes no check, and the loader calls no listener).
// Under `none` it scales with what the file touched, not with the project: the global and the
// built-ins once at `begin` and once at `end`, the modules the file reached once at `end`, the
// modules a warning names once at the next `begin`, each module once as it evaluates, and the
// global and built-ins once more around each external's first native load. Not measured yet: the
// lead measures it in B29's window.
import { realpathSync } from 'node:fs'
import { relative, sep } from 'node:path'
import { types } from 'node:util'
import type { ModuleId, RuntimeEventOf, SharedModule, SharedModules } from '@provino/types'
import { changedBy, ownDescriptors } from './external-probe.ts'
import { sharedStateLeakEvent, sharedStateStoppedEvent } from './leaks.ts'

type Key = string | symbol

/** The global object, by the name a warning gives it. */
const GLOBAL = 'globalThis'

/** The constructors whose `prototype` a file can patch. */
const PROTOTYPES: readonly string[] = [
  'Object',
  'Function',
  'Array',
  'String',
  'Number',
  'Boolean',
  'Symbol',
  'Date',
  'RegExp',
  'Error',
  'Promise',
  'Map',
  'Set',
]

/** The namespace objects a file can patch. */
const NAMESPACES: readonly string[] = ['Math', 'JSON', 'Reflect']

/** An exported object with more own keys than this is compared by its key count alone. */
const KEYS_LOOKED_INTO = 256

/** The key a collection's size is kept under, and the one an object's key count is kept under. */
const SIZE: unique symbol = Symbol('size')
const KEY_COUNT: unique symbol = Symbol('keys')

/**
 * One value of a module as the check holds it: the value (a getter, for an accessor read by its
 * descriptor) and its setter, and, for an object looked into, its own keys (or its size).
 */
interface Mark {
  readonly value: unknown
  readonly setter: unknown
  readonly children: ReadonlyMap<Key, Mark> | undefined
}

/** A value a file changed, as it left it (`undefined`: the file removed it). */
type Change =
  | {
      readonly kind: 'key'
      readonly target: string
      readonly key: Key
      readonly left: PropertyDescriptor | undefined
    }
  | { readonly kind: 'env'; readonly name: string; readonly left: string | undefined }
  | {
      readonly kind: 'module'
      readonly id: ModuleId
      readonly path: readonly Key[]
      readonly left: Mark | undefined
    }

/** The file running now, and what its global, built-ins and `process.env` began as. */
interface Running {
  readonly file: string
  readonly targets: ReadonlyMap<string, object>
  readonly began: ReadonlyMap<string, ReadonlyMap<Key, PropertyDescriptor>>
  readonly env: ReadonlyMap<string, string | undefined> | undefined
}

/** @internal */
export interface SharedStateOptions {
  /** The loader's shared modules; `undefined` checks the global alone. */
  readonly modules: SharedModules | undefined
  /** What module labels are relative to. */
  readonly rootDir: string
  /** Modules evaluated again for every file (the setup files): never shared state. */
  readonly perFile: readonly string[]
  /** Keys of the global the worker itself writes while a file runs (Istanbul's counters). */
  readonly ignoreGlobals: readonly Key[]
}

/**
 * The check of one worker under isolation `none`. No method throws.
 * @internal
 */
export interface SharedStateCheck {
  /**
   * The file `testFile` begins (after its setup files, before it loads), on `global`: what it
   * starts with is taken, and the warning for what the file before left and `testFile` starts
   * with is returned (`undefined` when there is nothing to say).
   */
  begin(testFile: string, global: object): RuntimeEventOf<'console'> | undefined
  /**
   * The file ended (after its teardown); `reached` is every module it loaded (its `deps`): what it
   * changed is kept for the next `begin`.
   */
  end(reached: readonly ModuleId[]): void
  /**
   * The loader's watcher of an external's first native load (`Loader.watchExternalLoads`): the
   * keys the load changes on the global and the built-ins are left out for the worker. Never
   * learns anything (its end says `false`).
   */
  watchExternalLoad(): (() => boolean) | null
  /** Stops hearing the loader. */
  stop(): void
}

/**
 * Makes the check of a worker whose isolation is `none` (`runner.ts` makes none otherwise).
 * @internal
 */
export function createSharedStateCheck(options: SharedStateOptions): SharedStateCheck {
  const { modules } = options
  const ignored = new Set<Key>(options.ignoreGlobals)
  /** The setup files and every test file this worker began: each is evaluated for its file. */
  const perFile = new Set<string>(options.perFile)
  const labels = new Map<ModuleId, string>()
  // A module's id is its real path, and the root may be reached through a link (`/tmp` on macOS).
  const roots = [options.rootDir, realRoot(options.rootDir)]
  const labelOf = (id: ModuleId): string => {
    let label = labels.get(id)
    if (label === undefined) {
      const path = roots.map((root) => relative(root, id)).find((at) => !at.startsWith('..'))
      label = path === undefined ? id : path.split(sep).join('/')
      labels.set(id, label)
    }
    return label
  }

  /** Each shared module as the last file that reached it left it, or as it finished evaluating. */
  const known = new Map<ModuleId, Mark>()
  /** Per object, the keys an external's first load changed: never a file's. */
  const external = new Map<string, Set<Key>>()
  let running: Running | undefined
  /** What the last file to end changed, as it left it. */
  let left: { readonly file: string; readonly changes: readonly Change[] } | undefined
  /** Every value a warning named: each is named once per worker. */
  const named = new Set<string>()
  /** Set once the check met an error: it stops, and the next `begin` sends one note. */
  let stopped: { readonly error: unknown; noted: boolean } | undefined

  const fail = (error: unknown): void => {
    stopped ??= { error, noted: false }
    running = undefined
    left = undefined
    known.clear()
  }

  const unlisten = modules?.onEvaluated((module) => {
    if (stopped !== undefined || perFile.has(module.id)) return
    try {
      known.set(module.id, moduleMark(module))
    } catch (error) {
      fail(error)
    }
  })

  const unwatch = modules?.watchExternalLoads(() => check.watchExternalLoad())

  const skipped = (target: string, key: Key): boolean =>
    (target === GLOBAL && ignored.has(key)) || external.get(target)?.has(key) === true

  const check: SharedStateCheck = {
    begin(testFile, global) {
      if (stopped !== undefined) {
        if (stopped.noted) return undefined
        stopped.noted = true
        return sharedStateStoppedEvent(stopped.error)
      }
      try {
        perFile.add(testFile)
        const targets = targetsOf(global)
        const began = new Map<string, ReadonlyMap<Key, PropertyDescriptor>>()
        for (const [name, target] of targets) began.set(name, ownDescriptors(target))
        const env = envOf(global)
        const now: Running = {
          file: testFile,
          targets,
          began,
          env: env === undefined ? undefined : new Map(Object.entries(env)),
        }
        const earlier = left
        left = undefined
        const event =
          earlier === undefined
            ? undefined
            : warnFor(earlier, now, testFile, modules, labelOf, named)
        running = now
        return event
      } catch (error) {
        fail(error)
        return undefined
      }
    },
    end(reached) {
      const file = running
      running = undefined
      if (file === undefined || stopped !== undefined) return
      try {
        const changes: Change[] = []
        for (const [name, began] of file.began) {
          const target = file.targets.get(name)
          if (target !== undefined) keyChanges(name, target, began, skipped, changes)
        }
        if (file.env !== undefined) envChanges(file.env, envOf(file.targets.get(GLOBAL)), changes)
        if (modules !== undefined) {
          for (const id of reached) {
            if (perFile.has(id)) continue
            const module = modules.get(id)
            if (module === undefined) continue
            const now = moduleMark(module)
            const before = known.get(id)
            known.set(id, now)
            if (before !== undefined) moduleChanges(id, before, now, changes)
          }
        }
        left = changes.length === 0 ? undefined : { file: file.file, changes }
      } catch (error) {
        fail(error)
      }
    },
    watchExternalLoad() {
      const file = running
      if (file === undefined || stopped !== undefined) return null
      let before: Map<string, Map<Key, PropertyDescriptor>>
      try {
        before = new Map()
        for (const [name, target] of file.targets) before.set(name, ownDescriptors(target))
      } catch (error) {
        fail(error)
        return null
      }
      return () => {
        try {
          for (const [name, target] of file.targets) {
            const was = before.get(name)
            if (was === undefined) continue
            for (const key of Reflect.ownKeys(target)) {
              if (
                !differs(was.get(key), Reflect.getOwnPropertyDescriptor(target, key), target, key)
              ) {
                continue
              }
              let keys = external.get(name)
              if (keys === undefined) {
                keys = new Set()
                external.set(name, keys)
              }
              keys.add(key)
            }
          }
        } catch (error) {
          fail(error)
        }
        return false
      }
    },
    stop() {
      unlisten?.()
      unwatch?.()
      running = undefined
      left = undefined
      known.clear()
    },
  }
  return check
}

function realRoot(root: string): string {
  try {
    return realpathSync(root)
  } catch {
    return root
  }
}

/** The global and the built-ins a file can patch, by the name a warning gives each. */
function targetsOf(global: object): Map<string, object> {
  const targets = new Map<string, object>([[GLOBAL, global]])
  for (const name of PROTOTYPES) {
    const made = objectAt(global, name)
    const prototype = made === undefined ? undefined : objectAt(made, 'prototype')
    if (prototype !== undefined) targets.set(`${name}.prototype`, prototype)
  }
  for (const name of NAMESPACES) {
    const namespace = objectAt(global, name)
    if (namespace !== undefined) targets.set(name, namespace)
  }
  return targets
}

/** An own data property's value that is an object or a function (read by its descriptor). */
function objectAt(owner: object, key: string): object | undefined {
  const value: unknown = Reflect.getOwnPropertyDescriptor(owner, key)?.value
  return (typeof value === 'object' || typeof value === 'function') && value !== null
    ? value
    : undefined
}

function envOf(global: object | undefined): Record<string, string | undefined> | undefined {
  if (global === undefined) return undefined
  const process = objectAt(global, 'process')
  const env = process === undefined ? undefined : objectAt(process, 'env')
  return env as Record<string, string | undefined> | undefined
}

/** A key absent, or present holding `undefined`: one mark for both. */
function absent(descriptor: PropertyDescriptor | undefined): boolean {
  return descriptor === undefined || ('value' in descriptor && descriptor.value === undefined)
}

/** Whether a key's descriptor changed (D127's comparison: a lazy global settling is none). */
function differs(
  before: PropertyDescriptor | undefined,
  now: PropertyDescriptor | undefined,
  target: object,
  key: Key,
): boolean {
  if (before === undefined || now === undefined) return absent(before) !== absent(now)
  return changedBy(before, now, target, key)
}

/** The keys of `target` that differ from `began`: only a changed key makes a `Change`. */
function keyChanges(
  name: string,
  target: object,
  began: ReadonlyMap<Key, PropertyDescriptor>,
  skipped: (target: string, key: Key) => boolean,
  into: Change[],
): void {
  let kept = 0
  for (const key of Reflect.ownKeys(target)) {
    const before = began.get(key)
    if (before !== undefined) kept++
    if (skipped(name, key)) continue
    const now = Reflect.getOwnPropertyDescriptor(target, key)
    if (differs(before, now, target, key)) into.push({ kind: 'key', target: name, key, left: now })
  }
  if (kept === began.size) return
  for (const [key, before] of began) {
    if (skipped(name, key) || Reflect.getOwnPropertyDescriptor(target, key) !== undefined) continue
    if (!absent(before)) into.push({ kind: 'key', target: name, key, left: undefined })
  }
}

function envChanges(
  began: ReadonlyMap<string, string | undefined>,
  env: Record<string, string | undefined> | undefined,
  into: Change[],
): void {
  if (env === undefined) return
  let kept = 0
  for (const name of Object.keys(env)) {
    const value = env[name]
    if (began.has(name)) kept++
    if (began.get(name) !== value) into.push({ kind: 'env', name, left: value })
  }
  if (kept === began.size) return
  for (const [name, value] of began) {
    if (!(name in env) && value !== undefined) into.push({ kind: 'env', name, left: undefined })
  }
}

/** One module's values: `module.exports` and one level into it, or an ES module's bindings. */
function moduleMark(module: SharedModule): Mark {
  const { exports } = module
  if (!module.esm) return { value: exports, setter: undefined, children: inside(exports, 2) }
  return { value: undefined, setter: undefined, children: bindingsOf(exports, module.reexports) }
}

/** A plain value, not looked into. */
function leaf(value: unknown): Mark {
  return { value, setter: undefined, children: undefined }
}

/**
 * An object's own keys as marks, `depth` levels deep, read by descriptor (an accessor by its
 * functions, never called); a collection by its size; a Proxy or a function not looked into.
 */
function inside(value: unknown, depth: number): Map<Key, Mark> | undefined {
  if (depth === 0 || typeof value !== 'object' || value === null || types.isProxy(value)) {
    return undefined
  }
  try {
    if (value instanceof Map || value instanceof Set) return new Map([[SIZE, leaf(value.size)]])
    const keys = Reflect.ownKeys(value)
    if (keys.length > KEYS_LOOKED_INTO) return new Map([[KEY_COUNT, leaf(keys.length)]])
    const marks = new Map<Key, Mark>()
    for (const key of keys) {
      if (key === '__esModule' || key === Symbol.toStringTag) continue
      const descriptor = Reflect.getOwnPropertyDescriptor(value, key)
      if (descriptor === undefined) continue
      marks.set(
        key,
        'value' in descriptor
          ? {
              value: descriptor.value,
              setter: undefined,
              children: inside(descriptor.value, depth - 1),
            }
          : { value: descriptor.get, setter: descriptor.set, children: undefined },
      )
    }
    return marks
  } catch {
    // A value the check can't list: compared by identity alone.
    return undefined
  }
}

/**
 * An ES (or JSON) module's exports: its own bindings through the loader's getters (the live
 * values), what `export *` added by its getter alone, and one level into each exported object.
 */
function bindingsOf(exports: unknown, reexports: ReadonlySet<string>): Map<Key, Mark> | undefined {
  if (typeof exports !== 'object' || exports === null || types.isProxy(exports)) return undefined
  const marks = new Map<Key, Mark>()
  const target: object = exports
  for (const key of Reflect.ownKeys(target)) {
    if (key === '__esModule' || key === Symbol.toStringTag) continue
    const descriptor: PropertyDescriptor | undefined = Reflect.getOwnPropertyDescriptor(target, key)
    if (descriptor === undefined) continue
    if ('value' in descriptor) {
      marks.set(key, {
        value: descriptor.value,
        setter: undefined,
        children: inside(descriptor.value, 1),
      })
      continue
    }
    if (typeof key === 'string' && reexports.has(key)) {
      marks.set(key, { value: descriptor.get, setter: descriptor.set, children: undefined })
      continue
    }
    let value: unknown
    try {
      value = descriptor.get?.call(target)
    } catch {
      // A binding still in its temporal dead zone: nothing to compare yet.
      continue
    }
    marks.set(key, { value, setter: undefined, children: inside(value, 1) })
  }
  return marks
}

function sameMark(a: Mark | undefined, b: Mark | undefined): boolean {
  if (a === undefined || b === undefined) return emptyMark(a) && emptyMark(b)
  return Object.is(a.value, b.value) && Object.is(a.setter, b.setter)
}

/** No value: absent, or `undefined` (one mark for both, as for a key of the global). */
function emptyMark(mark: Mark | undefined): boolean {
  return mark === undefined || (mark.value === undefined && mark.setter === undefined)
}

/** What changed in a module: its `module.exports`, or a value inside, never both. */
function moduleChanges(id: ModuleId, before: Mark, after: Mark, into: Change[]): void {
  if (!sameMark(before, after)) {
    into.push({ kind: 'module', id, path: [], left: after })
    return
  }
  childChanges(id, before.children, after.children, undefined, into)
}

/** The changed values under one mark; `parent` is the export they are inside, if any. */
function childChanges(
  id: ModuleId,
  before: ReadonlyMap<Key, Mark> | undefined,
  after: ReadonlyMap<Key, Mark> | undefined,
  parent: Key | undefined,
  into: Change[],
): void {
  if (before === undefined || after === undefined) return
  const pathOf = (key: Key): readonly Key[] => (parent === undefined ? [key] : [parent, key])
  for (const [key, mark] of after) {
    const old = before.get(key)
    if (!sameMark(old, mark)) {
      into.push({ kind: 'module', id, path: pathOf(key), left: mark })
    } else if (parent === undefined && old !== undefined) {
      // The same value: what is inside it is compared (one level, for an export only).
      childChanges(id, old.children, mark.children, key, into)
    }
  }
  for (const [key, old] of before) {
    if (!after.has(key) && !emptyMark(old)) {
      into.push({ kind: 'module', id, path: pathOf(key), left: undefined })
    }
  }
}

/** The mark at `path` under `root`, or `undefined` when there is none. */
function markAt(root: Mark, path: readonly Key[]): Mark | undefined {
  let mark: Mark | undefined = root
  for (const key of path) mark = mark?.children?.get(key)
  return mark
}

/** The label a warning gives a change. */
function labelOfChange(change: Change, labelOf: (id: ModuleId) => string): string {
  if (change.kind === 'key') return `${change.target}.${keyName(change.key)}`
  if (change.kind === 'env') return `process.env.${change.name}`
  let label = labelOf(change.id)
  change.path.forEach((key, at) => {
    if (key === SIZE) label += ' (size)'
    else if (key === KEY_COUNT) label += ' (keys)'
    else label += `${at === 0 ? ': ' : '.'}${keyName(key)}`
  })
  return label
}

function keyName(key: Key): string {
  return typeof key === 'string' ? key : `[${String(key)}]`
}

/**
 * The warning for what `left` changed that `now` starts with, naming each value once. A change to
 * the global, `process.env` or a module is one `registry` keeps apart; a built-in's is not.
 */
function warnFor(
  left: { readonly file: string; readonly changes: readonly Change[] },
  now: Running,
  testFile: string,
  modules: SharedModules | undefined,
  labelOf: (id: ModuleId) => string,
  named: Set<string>,
): RuntimeEventOf<'console'> | undefined {
  const kept: string[] = []
  let registryHelps = false
  const marks = new Map<ModuleId, Mark | undefined>()
  const moduleNow = (id: ModuleId): Mark | undefined => {
    if (!marks.has(id)) {
      const module = modules?.get(id)
      marks.set(id, module === undefined ? undefined : moduleMark(module))
    }
    return marks.get(id)
  }
  for (const change of left.changes) {
    if (!stillAsLeft(change, now, moduleNow)) continue
    const label = labelOfChange(change, labelOf)
    if (named.has(label)) continue
    named.add(label)
    kept.push(label)
    if (change.kind !== 'key' || change.target === GLOBAL) registryHelps = true
  }
  if (kept.length === 0) return undefined
  return sharedStateLeakEvent(left.file, testFile, kept, registryHelps)
}

/** Whether `now` starts with the value as the change left it. */
function stillAsLeft(
  change: Change,
  now: Running,
  moduleNow: (id: ModuleId) => Mark | undefined,
): boolean {
  if (change.kind === 'key') {
    const target = now.targets.get(change.target)
    const current = now.began.get(change.target)?.get(change.key)
    return target !== undefined && !differs(change.left, current, target, change.key)
  }
  if (change.kind === 'env') return now.env?.get(change.name) === change.left
  // A module that is gone (`resetModules`) holds nothing a file can start with.
  const root = moduleNow(change.id)
  return root !== undefined && sameMark(change.left, markAt(root, change.path))
}
