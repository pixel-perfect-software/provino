// B29b (D223): the shared-state check of isolation `none`. Under `none` every file of a worker
// shares one module graph and one global, so what one file writes there (a key of the global, a
// patched built-in prototype, `process.env`, a value a shared user module exports) is what the
// next file starts with, and a test may pass or fail by file order. This warns when that happens.
//
// What is fingerprinted, at two points of every file:
//   - the environment's global: each own key's descriptor (string and symbol keys);
//   - the built-ins a file can patch: the own keys of `Object.prototype`, `Array.prototype` and
//     the other prototypes in `BUILT_INS`, and of `Math`, `JSON` and `Reflect`;
//   - `process.env` (the worker's one copy under `none`): each variable's value;
//   - each user module of the shared registry (`sharedModulesOf`, never a `node_modules` file):
//     what it exports (a CommonJS module's `module.exports` too), and one level into each exported
//     object (its own keys, or a `Map`'s or `Set`'s size; a function is not looked into).
// The points: `begin`, after the file's setup files and before its test file loads (what a setup
// file writes is the same for every file, so it is no leak), and `end`, after the file's teardown.
// A module first evaluated while the file runs is fingerprinted as it finishes evaluating
// (`SharedModules.onEvaluated`), so a helper the file loads and then changes counts.
//
// What counts as a leak: a value the file changed between its `begin` and its `end` that is still
// as the file left it at the next file's `begin`. That is a write by file A that survives into file
// B's start, the sound approximation of "written by A and read by B": B may never read it (a
// warning that is not a failure in this order), and a write A undoes in its own `afterAll`, or that
// every file's setup file puts back, is never reported. A worker's last file is never reported,
// since no file starts with what it left. Missed: a module-level `let` no export reads (a closure is
// invisible from outside), anything deeper than one level into an export (`store.a.b`), a global
// object mutated inside (`document.body`'s children, a global `Map`), a write through an accessor
// that keeps its own state (`process.exitCode`), and `node_modules` packages (shared under every
// tier, so not `none`'s to report).
//
// What the user sees: one `console` warning (`level: 'warn'`, no task, the D22 warning's shape),
// emitted as the next file begins, naming the file that wrote and the values; each value is named
// once per worker. It is never a failure.
//
// Cost: nothing outside `none` (the runner makes no check, and the loader calls no listener). Under
// `none`, two walks a file over the global, the built-ins, `process.env` and every shared user
// module's exports, plus one walk of a module's exports as it first evaluates: on the order of
// 10 µs for a node global and a few dozen modules, and on the order of 100 µs for a jsdom global
// (about 870 keys) (estimates, not measured).
import { realpathSync } from 'node:fs'
import { relative, sep } from 'node:path'
import type { SharedModule, SharedModules } from '@provino/loader'
import type { ModuleId, RuntimeEventOf } from '@provino/types'
import { changedBy } from './external-probe.ts'
import { leakWarningEvent } from './leaks.ts'

/** The built-in objects whose own keys a file can patch, by the name the warning gives them. */
const BUILT_INS: readonly (readonly [label: string, find: (global: object) => unknown])[] = [
  ['Object.prototype', (global) => protoOf(global, 'Object')],
  ['Function.prototype', (global) => protoOf(global, 'Function')],
  ['Array.prototype', (global) => protoOf(global, 'Array')],
  ['String.prototype', (global) => protoOf(global, 'String')],
  ['Number.prototype', (global) => protoOf(global, 'Number')],
  ['Boolean.prototype', (global) => protoOf(global, 'Boolean')],
  ['Symbol.prototype', (global) => protoOf(global, 'Symbol')],
  ['Date.prototype', (global) => protoOf(global, 'Date')],
  ['RegExp.prototype', (global) => protoOf(global, 'RegExp')],
  ['Error.prototype', (global) => protoOf(global, 'Error')],
  ['Promise.prototype', (global) => protoOf(global, 'Promise')],
  ['Map.prototype', (global) => protoOf(global, 'Map')],
  ['Set.prototype', (global) => protoOf(global, 'Set')],
  ['Math', (global) => Reflect.get(global, 'Math')],
  ['JSON', (global) => Reflect.get(global, 'JSON')],
  ['Reflect', (global) => Reflect.get(global, 'Reflect')],
]

/** An exported object with more own keys than this is compared by its key count alone. */
const KEYS_LOOKED_INTO = 256

/** How many values one warning names before it counts the rest. */
const NAMED_PER_WARNING = 10

function realRoot(root: string): string {
  try {
    return realpathSync(root)
  } catch {
    return root
  }
}

function protoOf(global: object, name: string): unknown {
  const made: unknown = Reflect.get(global, name)
  return typeof made === 'function' ? Reflect.get(made, 'prototype') : undefined
}

/**
 * One value as a fingerprint holds it. `key`: an own key of a global or a built-in, by its
 * descriptor, compared as D127's probe compares (`changedBy`: a lazy global settling on its first
 * read is no write). `value`: anything else, by the identity of each part. `parent`: the label of
 * the value this one is inside, which a change reports instead.
 */
type Mark =
  | {
      readonly kind: 'key'
      readonly target: object
      readonly key: string | symbol
      readonly descriptor: PropertyDescriptor
    }
  | { readonly kind: 'value'; readonly parts: readonly unknown[]; readonly parent: string | null }

/** Labels to marks: what one source looked like at one point. */
type Marks = Map<string, Mark>

/** What the worker's shared state looked like at one point of a file. */
interface Fingerprint {
  readonly global: Marks
  /** Per module: a module evaluated again (`invalidate`, `resetModules`) replaces its entry. */
  readonly modules: Map<ModuleId, Marks>
}

/** A value a file changed, as it left it. `undefined`: the file removed it. */
interface Change {
  readonly label: string
  readonly module: ModuleId | null
  readonly mark: Mark | undefined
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
  readonly ignoreGlobals: readonly (string | symbol)[]
}

/**
 * The check of one worker under isolation `none`.
 * @internal
 */
export interface SharedStateCheck {
  /**
   * The file `testFile` begins (after its setup files, before it loads), on `global`: what it
   * starts with is taken, and the warning for what the file before left and `testFile` starts
   * with is returned (`undefined` when there is nothing to say).
   */
  begin(testFile: string, global: object): RuntimeEventOf<'console'> | undefined
  /** The file ended (after its teardown): what it changed is kept for the next `begin`. */
  end(): void
  /** Stops hearing the loader. */
  stop(): void
}

/**
 * Makes the check of a worker whose isolation is `none` (`runner.ts` makes none otherwise).
 * @internal
 */
export function createSharedStateCheck(options: SharedStateOptions): SharedStateCheck {
  const ignored = new Set<string | symbol>(options.ignoreGlobals)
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
  const shared = (module: SharedModule, testFile: string | undefined): boolean =>
    module.id !== testFile && !perFile.has(module.id)

  /** The file running now: its path, its global and what it began with. */
  let running: { file: string; global: object; began: Fingerprint } | undefined
  /** What the last file to end changed, as it left it. */
  let left: { file: string; changes: readonly Change[] } | undefined
  /** Every value a warning named: each is named once per worker. */
  const named = new Set<string>()

  const unlisten = options.modules?.onEvaluated((module) => {
    // A module the file loads begins as it finished evaluating; one loaded between files (in a
    // teardown) is taken at the next `begin` with the rest.
    if (running === undefined || !shared(module, running.file)) return
    running.began.modules.set(module.id, moduleMarks(module, labelOf(module.id)))
  })

  const take = (global: object, testFile: string): Fingerprint => {
    const modules = new Map<ModuleId, Marks>()
    for (const module of options.modules?.current() ?? []) {
      if (shared(module, testFile)) modules.set(module.id, moduleMarks(module, labelOf(module.id)))
    }
    return { global: globalMarks(global, ignored), modules }
  }

  return {
    begin(testFile, global) {
      const now = take(global, testFile)
      const event = left === undefined ? undefined : warnFor(left, now, testFile, named)
      left = undefined
      running = { file: testFile, global, began: now }
      return event
    },
    end() {
      const file = running
      running = undefined
      if (file === undefined) return
      const changes = changesBetween(file.began, take(file.global, file.file))
      left = changes.length === 0 ? undefined : { file: file.file, changes }
    },
    stop() {
      unlisten?.()
      running = undefined
      left = undefined
    },
  }
}

/** The warning for what `left` changed that `testFile` starts with, naming each value once. */
function warnFor(
  left: { readonly file: string; readonly changes: readonly Change[] },
  now: Fingerprint,
  testFile: string,
  named: Set<string>,
): RuntimeEventOf<'console'> | undefined {
  const kept: string[] = []
  for (const change of left.changes) {
    if (named.has(change.label)) continue
    const current =
      change.module === null
        ? now.global.get(change.label)
        : now.modules.get(change.module)?.get(change.label)
    // A module that is gone (`resetModules`) holds nothing a file can start with.
    if (change.module !== null && !now.modules.has(change.module)) continue
    if (!same(change.mark, current)) continue
    named.add(change.label)
    kept.push(change.label)
  }
  if (kept.length === 0) return undefined
  const shown = kept.slice(0, NAMED_PER_WARNING)
  const more = kept.length - shown.length
  const list = more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ')
  return leakWarningEvent(
    `Provino: ${left.file} changed shared state that ${testFile} starts with, under isolation 'none': ${list}. A test may pass or fail by file order: put ${kept.length === 1 ? 'it' : 'them'} back in the file that changed ${kept.length === 1 ? 'it' : 'them'} (an afterAll), or use isolation 'registry'.\n`,
  )
}

/** What changed from `before` to `after`, a value inside a changed one left out. */
function changesBetween(before: Fingerprint, after: Fingerprint): Change[] {
  const changes: Change[] = []
  collect(before.global, after.global, null, changes)
  for (const [id, marks] of after.modules) {
    // A module with nothing to compare with (evaluated outside any file) is taken next time.
    const earlier = before.modules.get(id)
    if (earlier !== undefined) collect(earlier, marks, id, changes)
  }
  return changes
}

function collect(before: Marks, after: Marks, module: ModuleId | null, into: Change[]): void {
  const changed = new Set<string>()
  const found: Change[] = []
  for (const [label, mark] of after) {
    if (same(before.get(label), mark)) continue
    changed.add(label)
    found.push({ label, module, mark })
  }
  for (const label of before.keys()) {
    if (after.has(label)) continue
    changed.add(label)
    found.push({ label, module, mark: undefined })
  }
  for (const change of found) {
    const mark = change.mark ?? before.get(change.label)
    const parent = mark?.kind === 'value' ? mark.parent : null
    if (parent !== null && changed.has(parent)) continue
    into.push(change)
  }
}

/** Whether two looks at one value saw the same thing (both absent included). */
function same(a: Mark | undefined, b: Mark | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  if (a.kind === 'key' && b.kind === 'key') {
    return !changedBy(a.descriptor, b.descriptor, b.target, b.key)
  }
  if (a.kind !== 'value' || b.kind !== 'value' || a.parts.length !== b.parts.length) return false
  return a.parts.every((part, at) => Object.is(part, b.parts[at]))
}

function keyName(key: string | symbol): string {
  return typeof key === 'string' ? key : `[${String(key)}]`
}

/** The global's own keys, the built-ins' and `process.env`. */
function globalMarks(global: object, ignored: ReadonlySet<string | symbol>): Marks {
  const marks: Marks = new Map()
  ownKeyMarks(global, 'globalThis', marks, ignored)
  for (const [label, find] of BUILT_INS) {
    const target = find(global)
    if (typeof target === 'object' && target !== null) ownKeyMarks(target, label, marks)
  }
  const env = processEnvOf(global)
  if (env !== undefined) {
    for (const name of Object.keys(env)) {
      marks.set(`process.env.${name}`, { kind: 'value', parts: [env[name]], parent: null })
    }
  }
  return marks
}

function ownKeyMarks(
  target: object,
  label: string,
  marks: Marks,
  ignored?: ReadonlySet<string | symbol>,
): void {
  for (const key of Reflect.ownKeys(target)) {
    if (ignored?.has(key) === true) continue
    const descriptor = Reflect.getOwnPropertyDescriptor(target, key)
    if (descriptor === undefined) continue
    marks.set(`${label}.${keyName(key)}`, { kind: 'key', target, key, descriptor })
  }
}

function processEnvOf(global: object): Record<string, string | undefined> | undefined {
  const process: unknown = Reflect.get(global, 'process')
  if (typeof process !== 'object' || process === null) return undefined
  const env: unknown = Reflect.get(process, 'env')
  return typeof env === 'object' && env !== null
    ? (env as Record<string, string | undefined>)
    : undefined
}

/**
 * One module's exports and one level into each exported object. An ES module's exports object is
 * the loader's own, so its getters (the live bindings) are read; a CommonJS module's
 * `module.exports` is the module's, so an accessor on it is compared by its functions and never
 * called.
 */
function moduleMarks(module: SharedModule, label: string): Marks {
  const marks: Marks = new Map()
  const { exports } = module
  if (!module.esm) marks.set(label, { kind: 'value', parts: [exports], parent: null })
  if (typeof exports !== 'object' || exports === null) return marks
  const parent = module.esm ? null : label
  for (const key of Reflect.ownKeys(exports)) {
    if (key === Symbol.toStringTag || key === '__esModule') continue
    const name = `${label}: ${keyName(key)}`
    let value: unknown
    if (module.esm) {
      try {
        value = Reflect.get(exports, key)
      } catch {
        // A binding still in its temporal dead zone: nothing to compare yet.
        continue
      }
    } else {
      const descriptor = Reflect.getOwnPropertyDescriptor(exports, key)
      if (descriptor === undefined) continue
      if (!('value' in descriptor)) {
        marks.set(name, { kind: 'value', parts: [descriptor.get, descriptor.set], parent })
        continue
      }
      value = descriptor.value
    }
    marks.set(name, { kind: 'value', parts: [value], parent })
    insideMarks(value, name, marks)
  }
  return marks
}

/** One level into an exported object: its own keys, or a collection's size. */
function insideMarks(value: unknown, label: string, marks: Marks): void {
  if (typeof value !== 'object' || value === null) return
  try {
    if (value instanceof Map || value instanceof Set) {
      marks.set(`${label} (size)`, { kind: 'value', parts: [value.size], parent: label })
      return
    }
    const keys = Reflect.ownKeys(value)
    if (keys.length > KEYS_LOOKED_INTO) {
      marks.set(`${label} (keys)`, { kind: 'value', parts: [keys.length], parent: label })
      return
    }
    for (const key of keys) {
      const descriptor = Reflect.getOwnPropertyDescriptor(value, key)
      if (descriptor === undefined) continue
      marks.set(`${label}.${keyName(key)}`, {
        kind: 'value',
        parts: 'value' in descriptor ? [descriptor.value] : [descriptor.get, descriptor.set],
        parent: label,
      })
    }
  } catch {
    // A proxy whose traps throw: nothing to compare.
  }
}
