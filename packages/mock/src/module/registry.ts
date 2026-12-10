// The module-mock registry (T4.7): one per test file. The loader asks `decide` once per import edge
// and `materialize` for a mocked id; `@provino/mock` owns everything between (registrations,
// `__mocks__` discovery, the factory's result per policy, automock, the isolation overlay).
//
// Brief B13b Gaps 4-6 shape it: the resolver is injected (D34), so `register` resolves at once and
// there is no queue and no `flush`; a virtual module's id stays inside the registry as
// `virtual:<specifier>`; the factory's result shape and missing-export behaviour are policy keys.
import { AsyncLocalStorage } from 'node:async_hooks'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type {
  LoadActual,
  LoadActualOptions,
  MaterializeOptions,
  MockDecision,
  MockPolicy,
  MockSpec,
  ModuleMockRegisterOptions,
  ModuleMockRegistry,
  ModulePolicy,
  ResolveKind,
  ResolveResult,
  Resolver,
} from '@provino/types'
import { MockError, MockTypeError } from '../errors.ts'
import { isObjectLike, isThenable } from '../internal/guards.ts'
import { createMockFn, ownMethodsForModuleValue } from '../mock-fn.ts'
import type { MockRegistry } from '../registry.ts'
import { type AutomockIntrinsics, automock } from './automock.ts'
import {
  coreName,
  createRootMockIndex,
  findAdjacentMock,
  isBareSpecifier,
  isCoreSpecifier,
  type ManualMock,
  type RootMockIndex,
} from './manual-mocks.ts'
import { type ModuleMessageCode, moduleMessage } from './messages.ts'

/**
 * Options for one `register` call (`ModuleMockRegisterOptions` in `@provino/types`, where the
 * registry's contract lives so the loader can take one by injection).
 * @public
 */
export type RegisterOptions = ModuleMockRegisterOptions

export type { MockDecision, ModuleMockRegistry }

/**
 * What `createModuleMockRegistry` needs.
 * @public
 */
export interface ModuleMockRegistryOptions {
  readonly policy: ModulePolicy
  readonly mockPolicy: MockPolicy
  /** The file's mock-function registry: every mock the registry makes joins it. */
  readonly mocks: MockRegistry
  /** The loader's resolver (D34): `@provino/mock` never builds one. */
  readonly resolver: Resolver
  /** Directories whose `__mocks__` hold root mocks (Jest `roots`); the first also roots error paths. */
  readonly roots: readonly string[]
  /** Extensions a manual mock may have (`.ts` or `ts`). */
  readonly extensions: readonly string[]
  /** Resolution conditions for `register`'s resolve (default none: the resolver's own). */
  readonly conditions?: readonly string[]
  /**
   * Loads a module's real exports (and a manual mock's file), bypassing the registry for that
   * module. Automock asks for a scratch load.
   */
  readonly loadActual: LoadActual
  /**
   * The root `__mocks__` trees, listed once per worker (`createRootMockIndex` over the same
   * `roots` and `extensions`). Without it the registry lists them itself, once per file.
   */
  readonly rootMocks?: RootMockIndex
  /**
   * The built-ins of the realm the file's modules are evaluated in, when it is not this one (a vm
   * context at the `realm` tier), read each time an automock is built: its values are made of
   * them. Absent: this realm's.
   */
  readonly intrinsics?: () => AutomockIntrinsics | undefined
}

interface Entry {
  readonly spec: MockSpec
  readonly specifier: string
  readonly from: string
}

const NOT_MOCKED: MockDecision = Object.freeze({ mocked: false })

/** The `LoadActual` options of each kind of real load, one object each (an automock adds `scratch`). */
const SYNC_LOAD: LoadActualOptions = Object.freeze({ sync: true })
// `require`'s view on the async path, under `syncMocks: 'settle'` (`#settles`).
const VALUE_LOAD: LoadActualOptions = Object.freeze({ moduleValue: true })

// The names @vitest/vitest's `filterPublicKeys` lets through without an error
// (runtime/moduleRunner/moduleMocker.ts L37-L52).
const PUBLIC_SYMBOLS: ReadonlySet<symbol> = new Set([
  Symbol.asyncIterator,
  Symbol.hasInstance,
  Symbol.isConcatSpreadable,
  Symbol.iterator,
  Symbol.match,
  Symbol.matchAll,
  Symbol.replace,
  Symbol.search,
  Symbol.split,
  Symbol.species,
  Symbol.toPrimitive,
  Symbol.toStringTag,
  Symbol.unscopables,
])

/** `pkg` or `@scope/pkg` from the last `node_modules` in a path, or `null`. */
function packageNameOf(path: string): string | null {
  const parts = path.split(sep === '\\' ? /[\\/]/ : '/')
  const at = parts.lastIndexOf('node_modules')
  const first = parts[at + 1]
  if (at === -1 || first === undefined || first === '') return null
  if (!first.startsWith('@')) return first
  const second = parts[at + 2]
  return second === undefined || second === '' ? null : `${first}/${second}`
}

class Registry implements ModuleMockRegistry {
  readonly #options: ModuleMockRegistryOptions
  readonly #policy: ModulePolicy
  readonly #entries = new Map<string, Entry>()
  /** The id a dual package's other ids stand for: one entry, one cached value. */
  readonly #canonical = new Map<string, string>()
  /**
   * Under `rootMockKey: 'mock-name'`: the entry id a mock call stands at, by the bare name it was
   * made on, for a name that has a root `__mocks__` file. `decide` asks it by the specifier as
   * written, so an importer whose own copy of the package resolves to another file is reached.
   */
  readonly #byName = new Map<string, string>()
  /** The bare specifier `decide` saw for an id that has no entry, for its manual-mock name. */
  readonly #specifiers = new Map<string, string>()
  /** Ids whose value is being built (a factory still running or pending). */
  readonly #building = new Set<string>()
  /** A cached mock Promise's result once it settles, for the sync path only (`#cached`). */
  readonly #settledValues = new WeakMap<object, unknown>()
  /** Ids whose automock's real load is running, at any scratch depth (`#automockOf`). */
  readonly #automocking = new Set<string>()
  /** The ids whose factory the current call stack, or async continuation, is inside; made on the first factory. */
  #inside: AsyncLocalStorage<ReadonlySet<string>> | null = null
  #values = new Map<string, unknown>()
  /**
   * Under `#settles`: the file whose `require` value each id's mock was built from, so one cached
   * mock serves both edges (`moduleValueFile`). A factory's id has none.
   */
  readonly #valueFiles = new Map<string, string>()
  /**
   * A sync edge can settle a mock (`syncMocks: 'settle'` under `awaitFactory`): every mock but a
   * factory's is built from `require`'s view, whichever edge asks first, and the loader shapes it
   * for an `import`. Otherwise the shape is the actual path's, as before.
   */
  readonly #settles: boolean
  #overlay: Map<string, unknown> | null = null
  /** Manual mocks by id; a root mock for an uninstalled package is seeded here by `decideUnresolved`. */
  readonly #manual = new Map<string, ManualMock | null>()
  /** The root mocks by name: the worker's list, or one of this registry's own. */
  readonly #rootMocks: RootMockIndex
  /** The ids `deepUnmock` named, and what they import under automock-all, and what those import. */
  readonly #deep = new Set<string>()
  /** `onGenerateMock`'s callbacks, in the order registered. */
  readonly #onGenerate: Array<(moduleId: string, moduleMock: unknown) => unknown> = []
  #automock: boolean
  #generation = 0
  #disposed = false

  constructor(options: ModuleMockRegistryOptions) {
    this.#options = options
    this.#policy = options.policy
    this.#automock = options.policy.automock
    this.#settles = options.policy.awaitFactory && options.policy.syncMocks === 'settle'
    this.#rootMocks =
      options.rootMocks ??
      createRootMockIndex({ roots: options.roots, extensions: options.extensions })
  }

  register(specifier: string, spec: MockSpec, options: RegisterOptions): void {
    this.#live()
    this.#generation++
    const targets = this.#identify(specifier, options.from, options.virtual === true, spec)
    const [primary] = targets
    if (primary === undefined) return
    // One entry for every id the specifier resolves to (a dual package's `import` and `require`
    // files), and one cached value: the first id stands for the group.
    const entry: Entry = { spec, specifier, from: options.from }
    if (this.#keyedByName(specifier)) this.#byName.set(specifier, primary)
    for (const id of targets) {
      this.#entries.set(id, entry)
      this.#canonical.set(id, primary)
      if (spec.kind === 'unmock' && spec.deep === true) this.#deep.add(id)
      else this.#deep.delete(id)
      this.#manual.delete(id)
      // A second registration drops the value already built only if the registration owns it.
      if (this.#policy.mockValueOwner === 'registration') {
        this.#values.delete(id)
        this.#overlay?.delete(id)
      }
    }
  }

  decide(
    resolvedId: string,
    importer: string,
    kind: 'esm' | 'cjs' | 'builtin',
    specifier?: string,
    importerFormat?: 'esm' | 'cjs',
  ): MockDecision {
    this.#live()
    // The fast path (B13c Gap 8): nothing registered, automock off and no root mock to apply, so
    // the answer is known before any lookup. A suite that mocks nothing pays this per edge.
    if (!this.active()) {
      return NOT_MOCKED
    }
    // A name with a root mock: the call on the name reaches this edge whatever file it resolved to.
    const named = this.#namedDecision(specifier)
    if (named !== null) return named
    const entry = this.#entries.get(resolvedId)
    if (entry !== undefined) {
      return entry.spec.kind === 'unmock'
        ? NOT_MOCKED
        : { mocked: true, id: this.#canonical.get(resolvedId) ?? resolvedId }
    }
    // Core modules are mocked only by an explicit call: never by automock-all or a root mock.
    if (kind === 'builtin') return NOT_MOCKED
    if (this.#automock && !this.#unmockedByPattern(resolvedId)) {
      // jest-runtime `_shouldMock`: what a deep-unmocked module imports is real, and so is what
      // those import in turn.
      if (this.#deep.has(importer)) {
        this.#deep.add(resolvedId)
        return NOT_MOCKED
      }
      this.#noteSpecifier(resolvedId, specifier)
      return { mocked: true, id: resolvedId }
    }
    if (this.#rootMocksApplyTo(importerFormat)) {
      // A specifier as written names the root mock (`pkg/sub` is `__mocks__/pkg/sub`, a relative
      // import has none); without one the package in the path stands in.
      const name =
        specifier === undefined
          ? packageNameOf(resolvedId)
          : isBareSpecifier(specifier)
            ? specifier
            : null
      const found = name === null ? null : this.#rootMocks.find(name)
      if (found !== null && found.path !== importer) {
        this.#noteSpecifier(resolvedId, specifier)
        return { mocked: true, id: resolvedId }
      }
    }
    return NOT_MOCKED
  }

  active(): boolean {
    this.#live()
    return (
      this.#entries.size > 0 ||
      this.#automock ||
      (this.#policy.rootMocksAutoApply && !this.#rootMocks.isEmpty())
    )
  }

  generation(): number {
    this.#live()
    return this.#generation
  }

  decideUnresolved(
    specifier: string,
    importer: string,
    importerFormat?: 'esm' | 'cjs',
  ): MockDecision {
    this.#live()
    if (isCoreSpecifier(specifier))
      return this.decide(`node:${coreName(specifier)}`, importer, 'builtin')
    const named = this.#namedDecision(specifier)
    if (named !== null) return named
    const id = this.#virtualId(specifier, importer)
    const entry = this.#entries.get(id)
    if (entry !== undefined) {
      if (entry.spec.kind === 'unmock') return NOT_MOCKED
      if (!this.#policy.virtualRelative && !isBareSpecifier(specifier)) {
        const shown = relative(this.#options.roots[0] ?? '', id.slice('virtual:'.length))
        throw new MockError(
          'unresolved-relative-mock',
          this.#text('unresolved-relative-mock', { id: `/${shown.split(sep).join('/')}` }),
        )
      }
      return { mocked: true, id }
    }
    // With no entry, only a root mock stands in: one seeded by an earlier edge, or found now.
    if (!this.#rootMocksApplyTo(importerFormat)) return NOT_MOCKED
    const seeded = this.#manual.get(id)
    const found = seeded ?? (isBareSpecifier(specifier) ? this.#rootMocks.find(specifier) : null)
    if (found == null || found.path === importer) return NOT_MOCKED
    this.#manual.set(id, found)
    return { mocked: true, id }
  }

  materialize(requested: string, options?: MaterializeOptions): unknown {
    this.#live()
    const sync = options?.sync === true
    const id = this.#canonical.get(requested) ?? requested
    // Asked for from inside its own factory, which is still building it. Under `re-enter` a
    // synchronous factory runs again for the inner request, as a require cycle loads the module
    // again (jest-runtime has no guard; one that never stops overflows the stack). Otherwise, and
    // always for an awaited factory, which would wait on itself, the clear error.
    if (
      this.#building.has(id) &&
      this.#inside?.getStore()?.has(id) === true &&
      (this.#policy.mockFactoryReentry === 'throw' || this.#policy.awaitFactory)
    ) {
      const error = new MockError(
        'circular-mock',
        this.#text('circular-mock', { raw: this.#entries.get(id)?.specifier ?? id }),
      )
      if (this.#policy.awaitFactory && !sync) return Promise.reject(error)
      throw error
    }
    const overlay = this.#overlay
    if (overlay?.has(id)) return this.#cached(overlay.get(id), sync)
    if (this.#values.has(id)) return this.#cached(this.#values.get(id), sync)
    this.#building.add(id)
    let value: unknown
    try {
      value = this.#create(id, sync)
    } catch (error) {
      this.#building.delete(id)
      throw error
    }
    const store = overlay ?? this.#values
    store.set(id, value)
    if (isThenable(value)) {
      // A failed build is not cached, as @vitest/mocker's `ManualMockedModule.resolve` doesn't.
      const settled = (): void => {
        this.#building.delete(id)
      }
      Promise.resolve(value).then(
        (result) => {
          settled()
          // Only the sync path reads it: a later `require` of a mock that has settled gets it.
          this.#settledValues.set(value, result)
        },
        () => {
          settled()
          if (store.get(id) === value) store.delete(id)
        },
      )
    } else {
      this.#building.delete(id)
      // A mock that is the module's whole value (an automocked function module, a factory's
      // mock) gets its methods as own keys, so an interop that copies own keys keeps them.
      ownMethodsForModuleValue(value)
    }
    return value
  }

  moduleValueFile(requested: string): string | null {
    this.#live()
    return this.#valueFiles.get(this.#canonical.get(requested) ?? requested) ?? null
  }

  mockFor(specifier: string, from: string): unknown {
    this.#live()
    // The id `require` of the name has: a name-keyed registration, whichever copy `from` resolves.
    const named = this.#namedDecision(specifier)
    if (named?.mocked === true) return this.materialize(named.id)
    return this.materialize(this.#idFor(specifier, from))
  }

  createMockFromModule(specifier: string, from: string): unknown {
    this.#live()
    return this.#automockOf(this.#idFor(specifier, from), from, false, undefined)
  }

  onResetModules(): void {
    this.#live()
    if (this.#policy.resetModulesClearsMocks) {
      this.#generation++
      this.#entries.clear()
      this.#canonical.clear()
      this.#byName.clear()
      this.#manual.clear()
    }
    if (this.#policy.mockValueOwner === 'module-registry' || this.#policy.resetModulesClearsMocks) {
      this.#values.clear()
      this.#overlay?.clear()
    }
  }

  onGenerateMock(callback: (moduleId: string, moduleMock: unknown) => unknown): void {
    this.#live()
    this.#onGenerate.push(callback)
  }

  setAutomock(enabled: boolean): void {
    this.#live()
    this.#generation++
    this.#automock = enabled
  }

  enterIsolation(caller = 'isolateModules', other = 'isolateModulesAsync'): void {
    this.#live()
    if (this.#overlay !== null) {
      throw new MockError('nested-isolation', this.#text('nested-isolation', { caller, other }))
    }
    this.#overlay = new Map()
  }

  exitIsolation(): void {
    this.#live()
    this.#overlay = null
  }

  dispose(): void {
    this.#disposed = true
    this.#entries.clear()
    this.#canonical.clear()
    this.#byName.clear()
    this.#specifiers.clear()
    this.#building.clear()
    this.#automocking.clear()
    this.#deep.clear()
    this.#onGenerate.length = 0
    this.#values.clear()
    this.#valueFiles.clear()
    this.#manual.clear()
    this.#overlay = null
    this.#inside?.disable()
    this.#inside = null
  }

  // ---- internals ----

  #live(): void {
    if (this.#disposed)
      throw new MockError('registry-disposed', this.#text('registry-disposed', {}))
  }

  #text(code: ModuleMessageCode, values: Readonly<Record<string, string>>): string {
    return moduleMessage(this.#policy, code, values)
  }

  #virtualId(specifier: string, from: string): string {
    return `virtual:${isBareSpecifier(specifier) ? specifier : resolve(dirname(from), specifier)}`
  }

  /** Resolves a registration's target to the id the loader will ask about. */
  #identify(specifier: string, from: string, virtual: boolean, spec: MockSpec): readonly string[] {
    if (isCoreSpecifier(specifier)) return [`node:${coreName(specifier)}`]
    const resolve = (kind: ResolveKind): ResolveResult =>
      this.#options.resolver.resolve(specifier, {
        importer: from,
        kind,
        conditions: this.#options.conditions ?? [],
      })
    const result = resolve(this.#policy.mockResolveKind)
    switch (result.type) {
      case 'file': {
        // A dual package resolves to one file for `import` and another for `require`: the mock
        // covers both, as `FileRegistry.invalidate` does. A kind that doesn't resolve is skipped.
        // Conditions can't change where a relative or absolute path points, so only a bare one asks.
        const targets = [result.path]
        if (!isBareSpecifier(specifier)) return targets
        for (const kind of ['import', 'require'] as const) {
          const other = resolve(kind)
          if (other.type === 'file' && !targets.includes(other.path)) targets.push(other.path)
        }
        return targets
      }
      case 'builtin':
        return [result.id]
      case 'virtual':
        return [`virtual:${specifier}`]
      case 'not-found': {
        // A root mock stands in for a package that isn't installed; anything else, an unmock
        // included (`mod-unmock-missing`), needs the flag when the dialect asks for it.
        // A virtual registration of that name counts first, for every kind of registration, as
        // jest-resolve's module id lookup checks the virtual mocks before it resolves.
        const allowed =
          virtual ||
          this.#entries.has(this.#virtualId(specifier, from)) ||
          !this.#policy.requireVirtualFlag ||
          this.#hasRootMock(specifier)
        if (!allowed) {
          throw new MockError(
            'module-missing',
            this.#text(spec.kind === 'unmock' ? 'unmock-module-missing' : 'module-missing', {
              specifier,
              from: this.#displayPath(from),
            }),
          )
        }
        return [this.#virtualId(specifier, from)]
      }
    }
  }

  /** Whether a mock call on `specifier` is keyed by the name: a bare one with a root mock, under the policy. */
  #keyedByName(specifier: string): boolean {
    return (
      this.#policy.rootMockKey === 'mock-name' &&
      !isCoreSpecifier(specifier) &&
      this.#hasRootMock(specifier)
    )
  }

  /** Whether a root `__mocks__` file stands for `specifier`, under a policy that applies them. */
  #hasRootMock(specifier: string): boolean {
    return this.#policy.rootMocksAutoApply && this.#rootMocks.find(specifier) !== null
  }

  /**
   * What the name-keyed registration of `specifier` says, whichever file the edge resolved to:
   * not mocked after an unmock, the registration's id otherwise, `null` when there is none.
   */
  #namedDecision(specifier: string | undefined): MockDecision | null {
    if (specifier === undefined || this.#byName.size === 0) return null
    const id = this.#byName.get(specifier)
    if (id === undefined) return null
    return this.#entries.get(id)?.spec.kind === 'unmock' ? NOT_MOCKED : { mocked: true, id }
  }

  /** The importer relative to the first root, with `/` separators and `.` for the root itself. */
  #displayPath(from: string): string {
    const root = this.#options.roots[0]
    const shown = root === undefined ? from : relative(root, from)
    return shown === '' ? '.' : shown.split(sep).join('/')
  }

  /**
   * Whether a root mock applies, with no mock call, to an edge from an importer run as
   * `importerFormat` (absent: CommonJS). A manual mock that asks for its own name is never given
   * itself: the caller compares the mock's file with the importer, as jest-runtime skips the
   * manual mock that is executing (`CjsLoader.requireModule`, `getCurrentlyExecutingManualMock`).
   */
  #rootMocksApplyTo(importerFormat: 'esm' | 'cjs' | undefined): boolean {
    return (
      this.#policy.rootMocksAutoApply &&
      (importerFormat !== 'esm' || this.#policy.rootMocksImporters === 'any')
    )
  }

  #unmockedByPattern(path: string): boolean {
    for (const pattern of this.#policy.unmockedPathPatterns) {
      pattern.lastIndex = 0
      if (pattern.test(path)) return true
    }
    return false
  }

  #chains(): AsyncLocalStorage<ReadonlySet<string>> {
    this.#inside ??= new AsyncLocalStorage()
    return this.#inside
  }

  /** Remembers the specifier `decide` was given for `id`: a bare one wins over a relative one. */
  #noteSpecifier(id: string, specifier: string | undefined): void {
    if (specifier === undefined) return
    const known = this.#specifiers.get(id)
    if (known === undefined || (!isBareSpecifier(known) && isBareSpecifier(specifier))) {
      this.#specifiers.set(id, specifier)
    }
  }

  /** A manual mock for `id`, by the entry's specifier or, with no entry, the package its path is in. */
  #manualFor(id: string, entry: Entry | undefined): ManualMock | null {
    const cached = this.#manual.get(id)
    if (cached !== undefined) return cached
    // Never re-derived from the path when a specifier was given: `pkg/sub` is not `pkg`.
    const name = entry?.specifier ?? this.#specifiers.get(id) ?? packageNameOf(id) ?? id
    // The root mock first, then `__mocks__/<file>` beside the resolved file, as `findManualMock`
    // does. A resolved file is its own id; a builtin or virtual id has no file to search beside.
    const found =
      this.#rootMocks.find(name) ??
      (isAbsolute(id) && !isCoreSpecifier(name) ? findAdjacentMock(id) : null)
    this.#manual.set(id, found)
    return found
  }

  /**
   * A cached value as the caller can take it: on the sync path, a Promise that has settled is its
   * result (`#settledValues`); anything else is as cached.
   */
  #cached(value: unknown, sync: boolean): unknown {
    if (!sync || !isThenable(value)) return value
    return this.#settledValues.has(value) ? this.#settledValues.get(value) : value
  }

  /** `sync`: built for a sync edge (`MaterializeOptions.sync`), with no Promise where none is needed. */
  #create(id: string, sync: boolean): unknown {
    const entry = this.#entries.get(id)
    const load = sync ? SYNC_LOAD : this.#settles ? VALUE_LOAD : undefined
    /** The real load of `file`; under `#settles` its value is `require`'s view of `file`. */
    const actual = (file: string, from: string): unknown => {
      this.#noteValueFile(id, file)
      return this.#options.loadActual(file, from, load)
    }
    if (entry === undefined) {
      const manual = this.#manualFor(id, undefined)
      if (manual !== null) return actual(manual.path, '')
      this.#noteValueFile(id, id)
      return this.#automockOf(id, '', false, load)
    }
    const spec = entry.spec
    switch (spec.kind) {
      case 'factory':
        this.#valueFiles.delete(id)
        return this.#runFactory(id, entry, spec.factory, sync)
      case 'redirect':
        return actual(spec.to, entry.from)
      case 'automock': {
        // `mock(p)` prefers a manual mock; a spy (`{ spy: true }`) never does.
        if (!spec.spy) {
          const manual = this.#manualFor(id, entry)
          if (manual !== null) return actual(manual.path, entry.from)
        }
        this.#noteValueFile(id, id)
        return this.#automockOf(id, entry.from, spec.spy, load)
      }
      case 'unmock':
        return actual(id, entry.from)
    }
  }

  /** Under `#settles`: `file` is the one whose `require` value `id`'s mock was built from. */
  #noteValueFile(id: string, file: string): void {
    if (this.#settles) this.#valueFiles.set(id, file)
  }

  /** `load`: the real load's options (`#create`'s); automock builds are rare, so `scratch` is added per build. */
  #automockOf(
    id: string,
    from: string,
    spy: boolean,
    load: LoadActualOptions | undefined,
  ): unknown {
    const options = this.#options
    const build = (actual: unknown): unknown => {
      try {
        let mock = automock(
          actual,
          this.#policy.automockShape,
          spy ? 'autospy' : 'automock',
          (o) => createMockFn(options.mockPolicy, options.mocks, o),
          options.intrinsics?.(),
        )
        for (const callback of this.#onGenerate) mock = callback(id, mock)
        return mock
      } catch (error) {
        if (error instanceof MockError && error.code === 'automock-no-metadata') {
          throw new MockError(error.code, this.#text('automock-no-metadata', { id }))
        }
        throw error
      }
    }
    // Asked for again while its real load runs (two automocked modules that import each other):
    // an empty automock stands in, as Jest's `_generateMock` seeds its metadata cache with
    // `getMetadata({})` before it loads. `#scratch` doesn't swap this set, so it sees every level.
    if (this.#automocking.has(id)) return build({})
    this.#automocking.add(id)
    let actual: unknown
    try {
      actual = this.#scratch(() => options.loadActual(id, from, { ...load, scratch: true }))
    } catch (error) {
      this.#automocking.delete(id)
      throw error
    }
    if (!isThenable(actual)) {
      this.#automocking.delete(id)
      return build(actual)
    }
    return Promise.resolve(actual)
      .finally(() => {
        this.#automocking.delete(id)
      })
      .then(build)
  }

  /**
   * Runs automock's real load with fresh mock values, as Jest's `_generateMock` swaps its mock
   * registry with its module registry (the loader swaps the module instances for a scratch load).
   * A mocked dependency of the real module is built again inside and dropped. Only the
   * synchronous part runs inside: an async load (`actual: 'async-import'`) shares the values
   * after its first await, as Vitest's automock loads its dependencies normally.
   */
  #scratch<T>(load: () => T): T {
    const values = this.#values
    const overlay = this.#overlay
    this.#values = new Map()
    this.#overlay = null
    try {
      return load()
    } finally {
      this.#values = values
      this.#overlay = overlay
    }
  }

  /** The id `specifier` names from `from`, as a registration resolves it, or a virtual or root-mocked one. */
  #idFor(specifier: string, from: string): string {
    if (isCoreSpecifier(specifier)) return `node:${coreName(specifier)}`
    const result = this.#options.resolver.resolve(specifier, {
      importer: from,
      kind: this.#policy.mockResolveKind,
      conditions: this.#options.conditions ?? [],
    })
    if (result.type === 'file') return result.path
    if (result.type === 'builtin') return result.id
    const found = this.decideUnresolved(specifier, from)
    if (found.mocked) return found.id
    throw new MockError(
      'module-missing',
      this.#text('unmock-module-missing', { specifier, from: this.#displayPath(from) }),
    )
  }

  #runFactory(
    id: string,
    entry: Entry,
    factory: (importOriginal: () => Promise<unknown>) => unknown,
    sync = false,
  ): unknown {
    const importOriginal = (): Promise<unknown> =>
      new Promise((done) => {
        done(this.#options.loadActual(id, entry.from))
      })
    const wrap = this.#policy.messages['factory-error']
    const helpful = (cause: unknown): unknown =>
      wrap === undefined ? cause : new Error(wrap, { cause })
    let result: unknown
    try {
      const inside = this.#chains()
      const chain = new Set(inside.getStore())
      chain.add(id)
      result = inside.run(chain, () => factory(importOriginal))
    } catch (error) {
      // Under `awaitFactory` every failure is a rejection, a synchronous throw included; a sync
      // edge throws it where it asked.
      if (this.#policy.awaitFactory && !sync) return Promise.reject(helpful(error))
      throw helpful(error)
    }
    // A sync edge takes a result that is no thenable at once; a thenable stays a Promise, which the
    // edge refuses by name.
    if (this.#policy.awaitFactory && (!sync || isThenable(result))) {
      return Promise.resolve(result).then(
        (value) => this.#shape(value, entry),
        (error: unknown) => {
          throw helpful(error)
        },
      )
    }
    return this.#shape(result, entry)
  }

  /** `factoryShape` and `missingFactoryExport`: what the consumer sees of the factory's result. */
  #shape(value: unknown, entry: Entry): unknown {
    const policy = this.#policy
    if (
      policy.factoryShape === 'namespace' &&
      (value === null || typeof value !== 'object' || Array.isArray(value))
    ) {
      throw new MockTypeError(
        'factory-not-object',
        this.#text('factory-not-object', { raw: entry.specifier }),
      )
    }
    // A Proxy only where a read must throw, so the Jest path pays nothing for it.
    if (policy.missingFactoryExport !== 'throw' || !isObjectLike(value) || isThenable(value)) {
      return value
    }
    const raw = entry.specifier
    return new Proxy(value, {
      get: (target, prop, receiver): unknown => {
        if (prop in target || prop === 'then' || prop === '__esModule') {
          return Reflect.get(target, prop, receiver)
        }
        if (typeof prop === 'symbol' && PUBLIC_SYMBOLS.has(prop)) return undefined
        throw new MockError(
          'missing-factory-export',
          this.#text('missing-factory-export', { name: String(prop), raw }),
        )
      },
    })
  }
}

/**
 * Creates a test file's module-mock registry. It never imports a dialect: every difference between
 * Jest and Vitest is a key of `options.policy`.
 * @public
 */
export function createModuleMockRegistry(options: ModuleMockRegistryOptions): ModuleMockRegistry {
  return new Registry(options)
}
