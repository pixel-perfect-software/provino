// T9.15: global setup and teardown. The coordinator imports each module through the loader in
// coordinator mode (U5), so a TypeScript setup, or one a Jest transformer handles, loads as a test
// file would, and calls it as the policy's `globalSetup.signature` says: `(globalConfig,
// projectConfig)` (Jest), or `(context)` with a returned or exported teardown (Vitest).
//
// Setup runs project by project in the order Jest's sequenced list reaches them, then the run's own
// hooks (Jest's root `globalSetup`, Vitest's root project's), and only for a project that has a file
// to run: a path several owners list once (Jest) or once for each (Vitest), as the policy's
// `sharedPath` says. A teardown runs after the run, in the order the policy says.
// `provide` collects the values workers get (`WorkerInit.provided`, merged by `providedFor`, read by
// the dialect's `inject` through `GlobalsHost.injectValue`); `onTestsRerun` is kept for the watch
// loop (T9.11).
import { interopDefault, type ResolvedGlobalSetup, type ResolvedProject } from '@provino/config'
import type { CoordinatorLoader } from '@provino/loader'
import { callBehaviour, createBehaviourLoader } from '@provino/policy'
import type { GlobalSetupContext } from '@provino/types'
import { OrchestratorError } from './errors.ts'
import { ABORTED, clientOption, isRecord, raceAbort, type TransformClientFor } from './util.ts'

/** One step to run after the run: a teardown module to import and call, or a function a setup returned. */
interface TeardownStep {
  readonly path: string
  readonly run: () => Promise<void>
}

type HookName = 'globalSetup' | 'globalTeardown'

/**
 * Refuses a provided value that can't cross to a worker, with Vitest 5.0.5's text and error:
 * `TestProject.provide` (`packages/vitest/src/node/project.ts` L124-L135) throws
 * `Cannot provide "<key>" because it's not serializable.` with the clone's error as its cause.
 * D115, `compat`: the neutral text is Vitest's because Jest has no `provide` to word it otherwise;
 * a dialect with other words would add a policy key for them.
 */
function assertCloneable(key: string, value: unknown): void {
  try {
    structuredClone(value)
  } catch (cause) {
    throw new Error(`Cannot provide "${key}" because it's not serializable.`, { cause })
  }
}

/**
 * Config values (a project's `ResolvedProject.provide`, the run's `RunGlobalHooks.provide`), each
 * checked as `provide()` checks: the run checks them all before any setup runs, as Vitest does when
 * it builds each `TestProject` (`_provideObject`, `project.ts` L564-L569).
 * @internal
 */
export function configProvided(
  values: Readonly<Record<string, unknown>> | undefined,
): Readonly<Record<string, unknown>> {
  for (const [key, value] of Object.entries(values ?? {})) assertCloneable(key, value)
  return values ?? {}
}

/** A run's checked config values: the run's own (`inherited`) and a project's (`own`). */
export interface ProvidedLayers {
  readonly inherited: Readonly<Record<string, unknown>>
  readonly own: Readonly<Record<string, unknown>>
}

/**
 * What a project's workers get (`WorkerInit.provided`): the run's config values, what the run's own
 * hooks provided, the project's config values, then what its setups provided, each over the one
 * before. Vitest 5.0.5's `getProvidedContext` (`project.ts` L138-L152): every project gets
 * `{ ...root.getProvidedContext(), ...own }`, whether or not it extends the root.
 * @internal
 */
export function providedFor(
  project: ResolvedProject,
  config: ProvidedLayers,
  run: GlobalSetupRun | undefined,
): Readonly<Record<string, unknown>> {
  return { ...config.inherited, ...run?.forRun, ...config.own, ...run?.forProject(project) }
}

/** A hook's function: what a setup or teardown module exports. */
type Hook = (...args: readonly unknown[]) => unknown

/**
 * A run's global setup, once it has run.
 * @internal
 */
export interface GlobalSetupRun {
  /** What the run's own hooks provided: every project's, under its own values (`providedFor`). */
  readonly forRun: Readonly<Record<string, unknown>>
  /**
   * What the setups `project` lists provided, in its order, each over the one before: under
   * `sharedPath: 'once'` a path another project ran gives that run's values.
   */
  forProject(project: ResolvedProject): Readonly<Record<string, unknown>>
  /**
   * Runs every teardown, in the policy's order. Each runs even when an earlier one threw; the first
   * error is then thrown (Jest stops at the first). Disposes the loaders.
   */
  teardown(): Promise<void>
}

/**
 * How a failing hook is reported on `stderr`, as Jest's CLI prints the error `runGlobalHook`
 * rewrites: the header (the reported error's class, then its message, which may run over several
 * lines), then the frames of what the hook threw, and no other line of its stack. The policy's
 * `globalSetup.failure` made that error: a stack with no frame of ours is its to keep.
 * @internal
 */
export function hookFailureReport(error: OrchestratorError): string {
  const { cause } = error
  if (!(cause instanceof Error)) return `${error.message}\n`
  const frames = (cause.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line))
  return `${[`${cause.name}: ${cause.message}`, ...frames].join('\n')}\n`
}

function isHook(value: unknown): value is Hook {
  return typeof value === 'function'
}

/** The function a module's `default` export gives, unwrapped as a compiled CommonJS file needs. */
function defaultFunction(namespace: unknown): Hook | undefined {
  if (!isRecord(namespace)) return undefined
  const value = interopDefault(namespace.default)
  return isHook(value) ? value : undefined
}

function named(namespace: unknown, key: string): Hook | undefined {
  if (!isRecord(namespace)) return undefined
  const value = namespace[key]
  return isHook(value) ? value : undefined
}

/**
 * What the run itself names beside the projects' own: Jest's root `globalSetup` and
 * `globalTeardown`, which a config with `projects` keeps in its global config, or a Vitest root
 * project's `globalSetup` and `provide` under `test.projects`. Every path is absolute.
 * @public
 */
export interface RunGlobalHooks extends Pick<ResolvedGlobalSetup, 'setup' | 'teardown'> {
  /**
   * Values every project's workers get under the project's own (Vitest's root `test.provide`):
   * checked before any setup runs, as a project's are.
   */
  readonly provide?: Readonly<Record<string, unknown>>
  /**
   * Who the run's own setups are for under the `project-with-teardown` signature: the context's
   * `name` and `project` (Vitest's root project). Absent: the first project's.
   */
  readonly project?: { readonly name: string; readonly root: string }
}

/** One hook to run: its path, the project it loads with, and whose it is (`undefined`: the run's). */
interface HookStep {
  readonly path: string
  readonly project: ResolvedProject
  readonly owner: ResolvedProject | undefined
}

/**
 * The hooks of `key` across `projects`, in project order, then the run's own with the first project
 * (its config and transform are the ones the module is loaded with). Under `once` each distinct
 * path runs once, with the first project that names it: Jest's `runGlobalHook` adds
 * `globalConfig[moduleName]` to the set of the projects' paths and, when no project names it,
 * calls it with the first test's config. Under `perOwner` each owner runs its own list.
 */
function hookSteps(
  projects: readonly ResolvedProject[],
  key: 'setup' | 'teardown',
  runHooks: RunGlobalHooks | undefined,
  perOwner: boolean,
): HookStep[] {
  const [first] = projects
  if (first === undefined) return []
  const owners: [ResolvedProject | undefined, readonly string[]][] = [
    ...projects.map((project): [ResolvedProject, readonly string[]] => [
      project,
      project.globalSetup?.[key] ?? [],
    ]),
    [undefined, runHooks?.[key] ?? []],
  ]
  const steps: HookStep[] = []
  let seen = new Set<string>()
  for (const [owner, paths] of owners) {
    if (perOwner) seen = new Set()
    for (const path of paths) {
      if (seen.has(path)) continue
      seen.add(path)
      steps.push({ path, project: owner ?? first, owner })
    }
  }
  return steps
}

/** What `runGlobalSetup` takes besides the projects. */
export interface GlobalSetupOptions {
  /** The run's own hooks (Jest's root `globalSetup` and `globalTeardown`). */
  readonly hooks?: RunGlobalHooks | undefined
  /**
   * The run's `signal` (Ctrl+C, SIGTERM). A setup that is still running when it aborts is given
   * up on, not waited for: the run ends interrupted, and what had set up is torn down. A teardown
   * running when it aborts is given up on too, and the next one starts; one that begins after it
   * was already aborted (the run was interrupted) gets to run, unless `forceSignal` aborts.
   */
  readonly signal?: AbortSignal | undefined
  /** The second Ctrl+C: no hook is waited for any longer, a teardown that hangs included. */
  readonly forceSignal?: AbortSignal | undefined
  /**
   * What a project's loader is given to read a transformer's output from the run's transform
   * service, so the transformer is not loaded here too.
   * @internal
   */
  readonly transformClientFor?: TransformClientFor | undefined
}

/** A signal that aborts when any of `signals` that exist does; one that never does for none. */
function anyOf(...signals: readonly (AbortSignal | undefined)[]): AbortSignal {
  return AbortSignal.any(signals.filter((signal) => signal !== undefined))
}

/**
 * Runs the global setup of `projects`, which are the ones that have a file to run, in the order
 * Jest's sequencer reaches them (the first project's config decides a path several share, and
 * the run's own hooks). Resolves with `undefined` when none has a setup or a teardown. A hook
 * that throws rejects with `ORCH_GLOBAL_SETUP_FAILED` after the teardowns of what had set up
 * already ran (a function a setup returned; a teardown module is a Jest hook, whose pairing with
 * a setup is not ours to guess, and Jest runs none then).
 * @internal
 */
export async function runGlobalSetup(
  projects: readonly ResolvedProject[],
  options: GlobalSetupOptions = {},
): Promise<GlobalSetupRun | undefined> {
  const perOwner = projects[0]?.policy.orchestrator.globalSetup.sharedPath === 'per-project'
  const setups = hookSteps(projects, 'setup', options.hooks, perOwner)
  const teardowns = hookSteps(projects, 'teardown', options.hooks, perOwner)
  if (setups.length === 0 && teardowns.length === 0) return undefined

  /**
   * What each setup provided, by `keyOf` its path and owner: under `once` a path runs once, so the
   * path alone, and every project that lists it reads that run's values.
   */
  const providedBy = new Map<string, Record<string, unknown>>()
  const keyOf = (owner: ResolvedProject | undefined, path: string): string =>
    perOwner ? `${owner === undefined ? 'run' : projects.indexOf(owner)}\0${path}` : path
  /** The teardowns of what a setup returned or exported, in the order those setups ran. */
  const returned: TeardownStep[] = []
  const loaders = new Map<ResolvedProject, Promise<CoordinatorLoader>>()

  function loaderOf(project: ResolvedProject): Promise<CoordinatorLoader> {
    let loader = loaders.get(project)
    if (loader === undefined) {
      // The loader and the transform behind it load when the first hook does: a run with no
      // global setup never pays for them.
      loader = import('@provino/loader').then(({ createCoordinatorLoader }) =>
        createCoordinatorLoader(
          project.rootDir,
          project.config.loader,
          project.policy.module,
          clientOption(options.transformClientFor?.(project.config.loader)),
        ),
      )
      loaders.set(project, loader)
    }
    return loader
  }

  async function disposeLoaders(): Promise<void> {
    const pending = [...loaders.values()]
    loaders.clear()
    for (const loader of await Promise.allSettled(pending)) {
      if (loader.status === 'fulfilled') loader.value.dispose()
    }
  }

  const contextOf = (step: HookStep): GlobalSetupContext => {
    const own: Record<string, unknown> = {}
    providedBy.set(keyOf(step.owner, step.path), own)
    const project =
      step.owner === undefined && options.hooks?.project !== undefined
        ? options.hooks.project
        : { name: step.project.name, root: step.project.rootDir }
    return {
      provide(key, value) {
        const name = String(key)
        assertCloneable(name, value)
        own[name] = value
      },
      onTestsRerun() {
        // Kept for the watch loop (T9.11): nothing re-runs yet, so there is nothing to call.
      },
      name: project.name,
      project,
    }
  }

  /**
   * Runs `body` as `hook` of `path` would: what it throws (an import that fails, a module that
   * isn't a function, the hook itself) is reported as the policy's `globalSetup.failure` says.
   */
  async function guarded(
    hook: HookName,
    path: string,
    project: ResolvedProject,
    body: () => Promise<void>,
  ): Promise<void> {
    try {
      await body()
    } catch (cause) {
      const reported = await callBehaviour(
        createBehaviourLoader(),
        project.policy.orchestrator.globalSetup.failure,
        cause,
        { hook, path },
      )
      throw new OrchestratorError('ORCH_GLOBAL_SETUP_FAILED', reported.message, {
        cause: reported,
      })
    }
  }

  /**
   * A Jest hook: the module imported and its function called with `(globalConfig, projectConfig)`,
   * the reader's two configs for the project (the same objects for its setup and its teardown, as
   * Jest passes one `globalConfig` to every hook), `{}` each when it gave none.
   */
  function callJestHook(hook: HookName, path: string, project: ResolvedProject): Promise<void> {
    return guarded(hook, path, project, async () => {
      const fn = defaultFunction(await (await loaderOf(project)).import(path))
      if (fn === undefined) throw new TypeError(`${hook} file must export a function at ${path}`)
      const args = project.globalSetup?.args ?? { globalConfig: {}, projectConfig: {} }
      await fn(args.globalConfig, args.projectConfig)
    })
  }

  const { signal, forceSignal } = options
  const interrupt = anyOf(signal, forceSignal)
  const force = anyOf(forceSignal)

  /**
   * Runs the steps, each even when an earlier one threw (the first error is then thrown). A step
   * that is still running when the run's signal aborts is given up on and the next one starts
   * (the signal means "stop waiting"); one that begins after the run was already interrupted is
   * given its time, and only the force signal cuts a hanging one short, and the rest.
   */
  async function runTeardowns(steps: readonly TeardownStep[]): Promise<void> {
    let first: unknown
    let failed = false
    let patient = signal?.aborted === true
    for (const step of steps) {
      if (forceSignal?.aborted === true) break
      try {
        const outcome = await raceAbort(step.run(), patient ? force : interrupt)
        if (outcome === ABORTED) patient = true
      } catch (error) {
        if (!failed) first = error
        failed = true
      }
    }
    if (failed) throw first
  }

  /** What a setup left to tear down, in the order the policy wants. */
  const ordered = (steps: readonly TeardownStep[]): readonly TeardownStep[] => {
    const [first] = projects
    return first?.policy.orchestrator.globalSetup.teardownOrder === 'reverse'
      ? steps.toReversed()
      : steps
  }

  /** One setup: the module imported, and called as the policy's signature says. */
  async function setUp(step: HookStep): Promise<void> {
    const { path, project } = step
    if (project.policy.orchestrator.globalSetup.signature === 'global-and-project-config') {
      await callJestHook('globalSetup', path, project)
      return
    }
    await guarded('globalSetup', path, project, async () => {
      const namespace = await (await loaderOf(project)).import(path)
      const fn = defaultFunction(namespace) ?? named(namespace, 'setup')
      const exported = named(namespace, 'teardown')
      if (fn === undefined && exported === undefined) {
        throw new TypeError(`globalSetup file must export a function, setup or teardown at ${path}`)
      }
      const result: unknown = fn === undefined ? undefined : await fn(contextOf(step))
      const teardown = typeof result === 'function' ? result : exported
      if (teardown !== undefined) {
        returned.push({
          path,
          run: () =>
            guarded('globalTeardown', path, project, async () => {
              await teardown()
            }),
        })
      }
    })
  }

  /** A signal came while setting up: no more setups, and no teardown module (see below). */
  let interrupted = false
  try {
    for (const step of setups) {
      // Each setup is waited for only until a signal comes (a hook that hangs can't be cancelled).
      const outcome = await raceAbort(setUp(step), interrupt)
      if (outcome === ABORTED) {
        interrupted = true
        break
      }
    }
  } catch (error) {
    // What had set up is torn down; the setup's own error is the one to report.
    try {
      await runTeardowns(ordered(returned))
    } catch {
      // The setup's error stands.
    }
    await disposeLoaders()
    throw error
  }

  // A Jest teardown module is imported only when the teardown runs, as Jest does.
  const modules: TeardownStep[] = teardowns.map(({ path, project }) => ({
    path,
    run: () => callJestHook('globalTeardown', path, project),
  }))

  const forRun: Record<string, unknown> = {}
  for (const step of setups) {
    if (step.owner === undefined) Object.assign(forRun, providedBy.get(keyOf(undefined, step.path)))
  }
  return {
    forRun,
    forProject(project) {
      const values: Record<string, unknown> = {}
      for (const path of project.globalSetup?.setup ?? []) {
        Object.assign(values, providedBy.get(keyOf(project, path)))
      }
      return values
    },
    async teardown() {
      try {
        // A run interrupted while setting up tears down what had set up (the functions setups
        // returned); a teardown module is a Jest hook, whose pairing with a setup is not ours to
        // guess (as when a setup throws), so none runs. The run itself ends with the signal's
        // reason (`run.ts`).
        await runTeardowns(ordered(interrupted ? returned : [...returned, ...modules]))
      } finally {
        await disposeLoaders()
      }
    },
  }
}
