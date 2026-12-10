// Track 8 §Types → Environment contract. The Jest and Vitest adapters live in the dialects
// (Track 11); `defineEnvironment` and `environment` are implemented where environments are
// (B10), typed by the signatures here. Track 8's `TestEventLike` placeholder is `LifecycleEvent`:
// Track 5 owns the real type.
import type { Context } from 'node:vm'
import type { JsonValue } from './clone-safe.ts'
import type { LifecycleEvent, LifecycleRef } from './runtime/lifecycle.ts'

/**
 * Which realm an environment's globals live in: the worker's own (`registry` and `none` tiers)
 * or a vm context (`realm` tier).
 * @public
 */
export type EnvironmentRealm = 'worker' | 'context'

/**
 * How long one environment instance lives: one file, or the whole worker (isolation `none`).
 * @public
 */
export type EnvironmentScope = 'file' | 'worker'

/**
 * A file's docblock pragmas by name without the `@`: a pragma with no value is `''`, and one given
 * twice or more holds every value in order.
 * @public
 */
export type Pragmas = Readonly<Record<string, string | readonly string[]>>

/**
 * The `process` a test file sees (the policy's `orchestrator.processObject`): `per-file`, a copy
 * of the worker's with listeners and an `env` of its own, or `shared`, the worker's own.
 * @public
 */
export type ProcessObject = 'per-file' | 'shared'

/**
 * Whose `Object.prototype` and `Error.prototype` a window's DOM classes end in (the policy's
 * `orchestrator.windowIntrinsics`): `worker`, the realm test code runs in, or `window`, the
 * window's own built-ins.
 * @public
 */
export type WindowIntrinsics = 'worker' | 'window'

/**
 * What an environment's `prepare` receives beside its options.
 * @public
 */
export interface EnvironmentPrepareContext {
  /**
   * Imports the module at `path` (an absolute path) through the project's transform, resolver and
   * module mappers, with no module mocks, and resolves with its exports as an `import` sees them.
   * The files it requires from the project go through the transform too; a file under
   * `node_modules`, and an `.mjs` file with what it imports, are imported by Node as they are, at
   * no extra cost. What it loads counts for no test under V8 coverage. For a module of the project's
   * own that an environment loads, such as a custom environment class written in TypeScript.
   */
  importProjectModule(path: string): Promise<unknown>
  /**
   * The realm the worker's files run in: `context` when each file gets a vm context of its own
   * (the isolation tier `realm`). Absent: `worker`.
   */
  readonly realm?: EnvironmentRealm
}

/**
 * What an environment's `setup` receives.
 * @public
 */
export interface EnvironmentSetupContext<Options> {
  readonly options: Options
  readonly realm: EnvironmentRealm
  readonly scope: EnvironmentScope
  readonly testPath: string
  /** The file's docblock pragmas. */
  readonly pragmas: Pragmas
  readonly console: Console
  /** Aborted when the worker cancels. */
  readonly signal: AbortSignal
  /**
   * The `process` to install on the global for the file (`orchestrator.processObject`): with
   * `per-file` the environment installs a copy of the worker's for the file (scope `worker`: one
   * for the worker) and puts the worker's back at teardown. Absent: `shared`.
   */
  readonly processObject?: ProcessObject
  /**
   * Whose built-ins a window's DOM classes end in (`orchestrator.windowIntrinsics`): with
   * `worker` a DOM environment re-links the window's prototype roots (jsdom's `EventTarget` and
   * `DOMException`) to the worker's `Object.prototype` and `Error.prototype` after it puts the
   * window on the global. Absent: `window`.
   */
  readonly windowIntrinsics?: WindowIntrinsics
}

/**
 * The instance an environment returns when `setup` was given `realm: 'context'`: `context` is
 * required. `Environment.setup` is typed to return `EnvironmentInstance` for both realms, so the
 * compiler does not hold an environment to this: the worker does, refusing an instance without
 * `context` (after its teardown) when it asked for the realm `context`. An environment that
 * supports that realm can name this type as its `setup`'s result for that branch.
 * @public
 */
export interface ContextEnvironmentInstance<G extends object = typeof globalThis>
  extends EnvironmentInstance<G> {
  readonly context: Context
}

/**
 * What a `teardown` reports when it left something behind (decision D22): an unremovable global is
 * a warning, not a failure. The file passes; the worker warns and tells the coordinator, which
 * recycles the worker.
 * @public
 */
export interface EnvironmentTeardownReport {
  /** Global keys the teardown could not restore, as strings (`String(symbol)` for a symbol key): a key a test added that can't be deleted, or a changed key that can't be redefined. Later files in this worker still see them. */
  readonly leakedGlobals: readonly string[]
  /**
   * Shared modules (`node_modules` files the worker loads once, absolute paths) that the file left
   * holding its own work: a timer of the module's own that the teardown cancelled, whose callback
   * alone would have reset the module's state. Under `module.reevaluateHookingExternals` the worker
   * evaluates each again in every later file (D127), so no later file meets that state.
   */
  readonly perFileModules?: readonly string[]
}

/**
 * The reads of the globals an environment installed for a file, heard from the accessors it
 * installed (`EnvironmentInstance.globalReads`), so a watcher need not redefine them.
 * @public
 */
export interface GlobalReadWatch {
  /**
   * Whether a read or write of `key`, whose descriptor on the global is now `descriptor`, reaches
   * the listener: the key is one this environment installed and its accessor is still the one
   * installed (not redefined since).
   */
  covers(key: string, descriptor: PropertyDescriptor): boolean
  /**
   * Calls `onRead` for each read or write of a covered key until the returned function is called.
   * One listener at a time: a second call replaces the first.
   */
  watch(onRead: () => void): () => void
}

/**
 * A set-up environment.
 * @public
 */
export interface EnvironmentInstance<G extends object = typeof globalThis> {
  /** What test code sees as `globalThis`. */
  readonly global: G
  /**
   * The vm context `global` belongs to. Required when `setup` was given `realm: 'context'`: the
   * worker, not the compiler, enforces it, refusing an instance without it (after calling its
   * `teardown`). Absent for the `worker` realm.
   */
  readonly context?: Context
  /**
   * The globals this environment installed for the file as accessors, with a way to hear their
   * reads without redefining them. The worker uses it while it watches a shared package's first
   * load (`ModulePolicy.reevaluateHookingExternals`); a key it does not cover is watched by
   * turning it into an accessor for that load. Absent: every changed key is watched that way.
   */
  readonly globalReads?: GlobalReadWatch
  /** Jest's `handleTestEvent`: sees every lifecycle event of the file (worker-local; see `LifecycleEvent`). */
  onTestEvent?(event: LifecycleEvent): void | PromiseLike<void>
  /**
   * Where a test or hook registered while another test or hook of the file runs goes, as this
   * environment's own state says: a suite of the file (as the lifecycle events named it) that has
   * not started yet or is still running its children, which the registration then joins, or
   * `undefined` to leave it to the runtime, which refuses it. Asked only for a registration the runtime would otherwise refuse.
   */
  registrationTarget?(): LifecycleRef | undefined
  /**
   * Puts the global back. Returning nothing means a clean teardown; returning a report means it
   * restored everything it could and names the keys it could not. Throw only for an unexpected
   * failure, which fails the file.
   */
  // biome-ignore lint/suspicious/noConfusingVoidType: `Promise<void>` from an `async teardown() {}` must stay assignable; `undefined` would reject it.
  teardown(): void | EnvironmentTeardownReport | Promise<void | EnvironmentTeardownReport>
}

/**
 * A test environment such as node or jsdom. Runs in the worker.
 * @public
 */
export interface Environment<
  Name extends string = string,
  Options = Record<string, never>,
  G extends object = typeof globalThis,
> {
  readonly name: Name
  /** The realms it supports. One that lists only `context` runs only at the `realm` tier. */
  readonly realms: readonly EnvironmentRealm[]
  /** Export conditions it implies. */
  readonly conditions?: readonly string[]
  /**
   * Runs once per worker (import jsdom, …); the result goes to every `setup`. `context` loads a
   * module of the project the way the project's tests load theirs; the worker always passes it.
   */
  prepare?(options: Options, context?: EnvironmentPrepareContext): unknown
  setup(
    context: EnvironmentSetupContext<Options>,
    prepared: unknown,
  ): EnvironmentInstance<G> | Promise<EnvironmentInstance<G>>
}

/**
 * Where a worker finds its `Environment`: the module and the export that holds it, plus the
 * options its `setup` receives. A ref to a *value*, not a function, so it can't be a `ModuleRef`;
 * it has the same `{ module, export }` shape, and crosses threads as data.
 * @public
 */
export interface EnvironmentRef {
  /**
   * Where the worker imports the environment from: an absolute path, or an absolute URL (a `file:`
   * URL, usually from `import.meta.resolve`). Not a bare package specifier: the worker would resolve
   * that from its own location, not the project's, so the coordinator resolves it first and the
   * worker rejects it (`ORCH_BAD_CONFIG`).
   */
  readonly module: string
  /** The name of the export that holds the environment. */
  readonly export: string
  /** What `setup` and `prepare` get as `options`. */
  readonly options: { readonly [key: string]: JsonValue }
  /**
   * What the dialect's `environmentResolver` reads of the project's environment config beside the
   * environment's own `options` (a Vitest project's whole `environmentOptions`, which a docblock
   * with no options gets). The environment's `setup` never sees it. Absent for most projects.
   */
  readonly resolverOptions?: { readonly [key: string]: JsonValue }
}

/**
 * What a worker asks a dialect to resolve when a file's docblock names an environment
 * (`@jest-environment jsdom`, `@jest-environment-options {...}`).
 * @public
 */
export interface EnvironmentPragmaRequest {
  /** The pragma's value as written: a name, a package or a path. */
  readonly name: string
  /** The options pragma, parsed (`null` when the file gives none). */
  readonly options: JsonValue
  /** The project root. */
  readonly rootDir: string
  /** The test file whose docblock names the environment. */
  readonly testPath: string
  /** The project's own environment, whose options (`testEnvironmentOptions`, `globals`) the file's build on. */
  readonly base: EnvironmentRef
}

/**
 * A dialect's way to turn a file's environment pragma into an `EnvironmentRef` (its `module` an
 * absolute path or URL). Loaded in the worker by `ModuleRef`; it may throw the dialect's own error
 * for a name that doesn't resolve.
 * @public
 */
export type EnvironmentResolver = (
  request: EnvironmentPragmaRequest,
) => EnvironmentRef | Promise<EnvironmentRef>

/**
 * The options each built-in environment takes.
 * @public
 */
export interface EnvironmentOptionsMap {
  /** The Node environment takes no options. */
  readonly node: Record<string, never>
  /** Options for the `jsdom` environment. */
  readonly jsdom: {
    readonly html?: string
    readonly url?: string
    readonly userAgent?: string
    readonly pretendToBeVisual?: boolean
    /** The export conditions the resolver uses for this project's imports (replaces `browser`). */
    readonly customExportConditions?: readonly string[]
    /**
     * Install no-op stand-ins for what jsdom lacks (`matchMedia`, `scrollIntoView`, `animate`,
     * `ResizeObserver`, and a `getClientRects` that gives a rendered element one empty box), each only
     * where the window has none. Off unless set; a native project's config turns it on by default.
     */
    readonly standIns?: boolean
    /** jsdom's own constructor options, as JSON (a config's `environmentOptions` is JSON). */
    readonly jsdom?: Readonly<Record<string, JsonValue>>
  }
  /** Options for the `happy-dom` environment. */
  readonly 'happy-dom': {
    /** The window's `location`. Default `http://localhost:3000`. */
    readonly url?: string
    /** The window's `innerWidth`. happy-dom's default when absent. */
    readonly width?: number
    /** The window's `innerHeight`. happy-dom's default when absent. */
    readonly height?: number
    /**
     * happy-dom's own `settings` bag. `disableErrorCapturing` is always forced to `true` (an error in
     * the file's code is the runtime's to charge, not happy-dom's to capture), so a value set here
     * for it is overridden.
     */
    readonly settings?: Readonly<Record<string, JsonValue>>
  }
}

/**
 * A built-in environment's name.
 * @public
 */
export type BuiltinEnvironmentName = keyof EnvironmentOptionsMap

/**
 * An environment in config: a built-in name, a built-in with checked options, or a custom one
 * (a package or path) with free-form options.
 * @public
 */
export type EnvironmentConfig<Name extends string = string> =
  | BuiltinEnvironmentName
  | {
      [N in BuiltinEnvironmentName]: {
        readonly name: N
        readonly options?: EnvironmentOptionsMap[N]
      }
    }[BuiltinEnvironmentName]
  | {
      readonly name: Name extends BuiltinEnvironmentName ? never : Name
      readonly options?: Readonly<Record<string, unknown>>
    }

/**
 * The signature of the `environment()` config helper: a literal built-in name gets its options
 * checked (a plain union with a `{ name: string }` arm would accept `jsdom` with `width`).
 * @public
 */
export type EnvironmentHelper = <const N extends string>(
  config: N extends BuiltinEnvironmentName
    ? { readonly name: N; readonly options?: EnvironmentOptionsMap[N] }
    : { readonly name: N; readonly options?: Readonly<Record<string, unknown>> },
) => EnvironmentConfig<N>
