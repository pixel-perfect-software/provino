// The reported tasks a Vitest 5.0.5 reporter is handed (packages/vitest/src/node/reporters/reported-tasks.ts:
// `TestModule`, `TestSuite`, `TestCase`, `TestCollection`) and the `TestProject` they name, over the
// run state Provino folds from its events. One object per task for the whole run, as Vitest keeps
// them (a reporter may key a map by them). What Provino has no data for, or whose objects are
// Vitest's own (`task`, `viteEnvironment`), throws `VitestReporterHostError` naming the member.
import { join } from 'node:path'
import type {
  SerializedError,
  SuiteTask,
  TaskId,
  TaskNode,
  TaskResult,
  TestTask,
} from '@provino/types'
import {
  childrenOf,
  type FileState,
  isSkipped,
  type RunState,
  rootOf,
  type VitestAnnotation,
} from './run-state.ts'

/**
 * The code a `VitestReporterHostError` carries: the dialect's `VITEST_DIALECT_NOT_BUILT` for a
 * member `provino vitest` doesn't host, `VITEST_REPORTER_LOAD` for a reporter module that failed
 * to load.
 * @public
 */
export type VitestReporterHostErrorCode = 'VITEST_DIALECT_NOT_BUILT' | 'VITEST_REPORTER_LOAD'

/**
 * A member of Vitest's reporter API that `provino vitest` doesn't host, or a reporter that failed
 * to load.
 * @public
 */
export class VitestReporterHostError extends Error {
  override readonly name = 'VitestReporterHostError'
  readonly code: VitestReporterHostErrorCode

  constructor(
    code: VitestReporterHostErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options)
    this.code = code
  }
}

/**
 * Throws for a member `provino vitest` doesn't host.
 * @internal
 */
export function notHosted(member: string): never {
  throw new VitestReporterHostError(
    'VITEST_DIALECT_NOT_BUILT',
    `${member} is not hosted by provino vitest's reporter API`,
  )
}

/**
 * `TestResult` (reported-tasks.ts): what `TestCase.result()` gives.
 * @public
 */
export type VitestTestResult =
  | { readonly state: 'pending'; readonly errors: undefined }
  | { readonly state: 'passed'; readonly errors: readonly SerializedError[] | undefined }
  | { readonly state: 'failed'; readonly errors: readonly SerializedError[] }
  | { readonly state: 'skipped'; readonly errors: undefined; readonly note: string | undefined }

/**
 * `TestDiagnostic`: `startTime` is the coordinator's monotonic clock (`performance.now()` of the
 * worker), not a wall time; `heap` is never measured.
 * @public
 */
export interface VitestTestDiagnostic {
  readonly slow: boolean
  readonly heap: number | undefined
  readonly duration: number
  readonly startTime: number
  readonly retryCount: number
  readonly repeatCount: number
  readonly flaky: boolean
}

/**
 * A project of the run, as the host is given it.
 * @public
 */
export interface VitestHostedProject {
  readonly name: string
  readonly root: string
  /** The project's resolved `test` config (with `root`). */
  readonly config: Readonly<Record<string, unknown>>
}

type Entity = VitestTestModule | VitestTestSuite | VitestTestCase

/**
 * The reported entities of one run, made once per task; `reset()` starts the next run.
 * @internal
 */
export class ReportedEntities {
  readonly #state: RunState
  readonly #byId = new Map<TaskId, Entity>()
  /** Which file holds a task id, built on the first lookup that misses. */
  #fileOfId: Map<TaskId, FileState> | undefined
  readonly #projects: readonly VitestTestProject[]
  readonly #root: VitestTestProject
  readonly #rootConfig: Readonly<Record<string, unknown>>

  constructor(
    state: RunState,
    projects: readonly VitestHostedProject[],
    rootConfig: Readonly<Record<string, unknown>>,
    vitest: () => unknown,
  ) {
    this.#state = state
    this.#rootConfig = rootConfig
    const rootName = typeof rootConfig.name === 'string' ? rootConfig.name : ''
    this.#projects = projects.map(
      (project) => new VitestTestProject(project.name, project.config, rootConfig, vitest),
    )
    this.#root =
      this.#projects.find((project) => project.config.root === rootConfig.root) ??
      new VitestTestProject(rootName, rootConfig, rootConfig, vitest)
  }

  reset(): void {
    this.#byId.clear()
    this.#fileOfId = undefined
  }

  get projects(): readonly VitestTestProject[] {
    return this.#projects
  }

  get rootProject(): VitestTestProject {
    return this.#root
  }

  projectByName(name: string): VitestTestProject | undefined {
    return (
      this.#projects.find((project) => project.name === name) ??
      (this.#root.name === name ? this.#root : undefined)
    )
  }

  projectOf(file: FileState): VitestTestProject {
    return (
      this.#projects[file.info.projectIndex ?? 0] ??
      this.projectByName(file.info.project) ??
      this.#root
    )
  }

  rootOf(file: FileState): string {
    return rootOf(this.#state, file.info)
  }

  /** `globalConfig.slowTestThreshold`: Vitest's default 300 ms. */
  get slowTestThreshold(): number {
    const value = this.#rootConfig.slowTestThreshold
    return typeof value === 'number' ? value : 300
  }

  /** Whether the file's project records task locations (`includeTaskLocation`, runner/suite.ts L430). */
  locates(file: FileState): boolean {
    const own = this.projectOf(file).config.includeTaskLocation
    return (own ?? this.#rootConfig.includeTaskLocation) === true
  }

  /** The entity of a task id, or `undefined` (`vitest.state.getReportedEntityById`). */
  byId(id: TaskId): Entity | undefined {
    const known = this.#byId.get(id)
    if (known !== undefined) return known
    let file = this.#fileOfId?.get(id)
    if (file === undefined) {
      this.#fileOfId = new Map()
      for (const each of this.#state.files.values()) {
        this.#fileOfId.set(each.info.fileId, each)
        for (const node of each.nodes.keys()) this.#fileOfId.set(node, each)
      }
      file = this.#fileOfId.get(id)
    }
    if (file === undefined) return undefined
    if (file.info.fileId === id) return this.module(file)
    const node = file.nodes.get(id)
    return node === undefined ? undefined : this.entity(file, node)
  }

  module(file: FileState): VitestTestModule {
    const known = this.#byId.get(file.info.fileId)
    if (known instanceof VitestTestModule) return known
    const made = new VitestTestModule(this, file)
    this.#byId.set(file.info.fileId, made)
    return made
  }

  entity(file: FileState, node: TaskNode): Entity {
    if (node.type === 'file') return this.module(file)
    const known = this.#byId.get(node.id)
    if (known !== undefined) return known
    const made =
      node.type === 'suite'
        ? new VitestTestSuite(this, file, node)
        : new VitestTestCase(this, file, node)
    this.#byId.set(node.id, made)
    return made
  }
}

/**
 * `TestProject`: `name`, `config` (the project's resolved `test` config with its root and name),
 * `globalConfig` (the root's) and `vitest`; the members Provino has no data for throw.
 * @public
 */
export class VitestTestProject {
  readonly name: string
  readonly config: Readonly<Record<string, unknown>>
  readonly globalConfig: Readonly<Record<string, unknown>>
  readonly #vitest: () => unknown

  /** @internal */
  constructor(
    name: string,
    config: Readonly<Record<string, unknown>>,
    globalConfig: Readonly<Record<string, unknown>>,
    vitest: () => unknown,
  ) {
    this.name = name
    this.config = { ...config, name }
    this.globalConfig = globalConfig
    this.#vitest = vitest
  }

  get vitest(): unknown {
    return this.#vitest()
  }

  get serializedConfig(): never {
    return notHosted('TestProject.serializedConfig')
  }

  get vite(): never {
    return notHosted('TestProject.vite')
  }

  get browser(): undefined {
    return undefined
  }

  provide(): never {
    return notHosted('TestProject.provide')
  }

  getProvidedContext(): never {
    return notHosted('TestProject.getProvidedContext')
  }

  toJSON(): { readonly name: string } {
    return { name: this.name }
  }
}

/**
 * `TestCollection`: a module's or suite's direct children.
 * @public
 */
export class VitestTestCollection {
  readonly #children: () => readonly (VitestTestSuite | VitestTestCase)[]

  /** @internal */
  constructor(children: () => readonly (VitestTestSuite | VitestTestCase)[]) {
    this.#children = children
  }

  get size(): number {
    return this.#children().length
  }

  at(index: number): VitestTestSuite | VitestTestCase | undefined {
    return this.#children().at(index)
  }

  array(): (VitestTestSuite | VitestTestCase)[] {
    return [...this.#children()]
  }

  *allTests(state?: VitestTestResult['state']): Generator<VitestTestCase, undefined, void> {
    for (const child of this.#children()) {
      if (child.type === 'suite') yield* child.children.allTests(state)
      else if (state === undefined || child.result().state === state) yield child
    }
  }

  *tests(state?: VitestTestResult['state']): Generator<VitestTestCase, undefined, void> {
    for (const child of this.#children()) {
      if (child.type === 'test' && (state === undefined || child.result().state === state)) {
        yield child
      }
    }
  }

  *allSuites(): Generator<VitestTestSuite, undefined, void> {
    for (const child of this.#children()) {
      if (child.type === 'suite') {
        yield child
        yield* child.children.allSuites()
      }
    }
  }

  *suites(): Generator<VitestTestSuite, undefined, void> {
    for (const child of this.#children()) if (child.type === 'suite') yield child
  }

  *[Symbol.iterator](): Generator<VitestTestSuite | VitestTestCase, undefined, void> {
    yield* this.#children()
  }
}

function collectionOf(
  entities: ReportedEntities,
  file: FileState,
  id: TaskId,
): VitestTestCollection {
  return new VitestTestCollection(() =>
    childrenOf(file, id).flatMap((node) => {
      const entity = entities.entity(file, node)
      return entity.type === 'module' ? [] : [entity]
    }),
  )
}

/** `'passed' | 'failed' | 'skipped' | 'pending'` from a suite's or file's result. */
function stateOf(
  mode: TaskNode['mode'] | undefined,
  state: TaskResult['state'] | undefined,
): 'pending' | 'passed' | 'failed' | 'skipped' {
  if (state === 'fail') return 'failed'
  if (state === 'pass') return 'passed'
  if (state === 'skip' || state === 'todo' || mode === 'skip' || mode === 'todo') return 'skipped'
  return 'pending'
}

/**
 * `TestModule`: one test file.
 * @public
 */
export class VitestTestModule {
  readonly type = 'module'
  readonly #entities: ReportedEntities
  readonly #file: FileState

  /** @internal */
  constructor(entities: ReportedEntities, file: FileState) {
    this.#entities = entities
    this.#file = file
  }

  get id(): TaskId {
    return this.#file.info.fileId
  }

  get moduleId(): string {
    return join(this.#entities.rootOf(this.#file), this.#file.info.path)
  }

  get relativeModuleId(): string {
    return this.#file.info.path
  }

  get project(): VitestTestProject {
    return this.#entities.projectOf(this.#file)
  }

  get location(): undefined {
    return undefined
  }

  get children(): VitestTestCollection {
    return collectionOf(this.#entities, this.#file, this.#file.info.fileId)
  }

  get task(): never {
    return notHosted('TestModule.task')
  }

  get viteEnvironment(): never {
    return notHosted('TestModule.viteEnvironment')
  }

  /**
   * `pending` until the file ends, from its queueing on: `cli/vitest-custom-reporter` records
   * `onTestModuleQueued` seeing `pending` (Vitest's `queued` result state is not set by then).
   */
  state(): 'queued' | 'pending' | 'passed' | 'failed' | 'skipped' {
    const result = this.#file.result
    return result === undefined ? 'pending' : stateOf(undefined, result.state)
  }

  ok(): boolean {
    return this.state() !== 'failed'
  }

  /** `task.result.errors`: the file's own errors, a collection's among them, once. */
  errors(): readonly SerializedError[] {
    const own = this.#file.result?.errors ?? []
    return own.length > 0 ? own : this.#file.collectErrors
  }

  meta(): Readonly<Record<string, unknown>> {
    return this.#file.nodes.get(this.#file.info.fileId)?.meta ?? {}
  }

  diagnostic(): {
    readonly environmentSetupDuration: number
    readonly prepareDuration: number
    readonly collectDuration: number
    readonly setupDuration: number
    readonly duration: number
    readonly heap: number | undefined
    readonly importDurations: Readonly<Record<string, never>>
  } {
    return {
      environmentSetupDuration: 0,
      prepareDuration: 0,
      collectDuration: 0,
      setupDuration: 0,
      duration: this.#file.result?.durationMs ?? 0,
      heap: this.#file.result?.heapUsedBytes,
      importDurations: {},
    }
  }

  toTestSpecification(): never {
    return notHosted('TestModule.toTestSpecification')
  }

  toJSON(): { readonly type: 'module'; readonly moduleId: string } {
    return { type: 'module', moduleId: this.moduleId }
  }
}

abstract class ReportedTask<N extends SuiteTask | TestTask> {
  protected readonly entities: ReportedEntities
  protected readonly file: FileState
  protected readonly node: N

  /** @internal */
  constructor(entities: ReportedEntities, file: FileState, node: N) {
    this.entities = entities
    this.file = file
    this.node = node
  }

  get id(): TaskId {
    return this.node.id
  }

  get name(): string {
    return this.node.name
  }

  /** The names from the file down, joined with `' > '` (`getTestName`). */
  get fullName(): string {
    const names: string[] = []
    let node: TaskNode | undefined = this.node
    while (node !== undefined && node.type !== 'file') {
      names.unshift(node.name)
      node = node.parentId === null ? undefined : this.file.nodes.get(node.parentId)
    }
    return names.join(' > ')
  }

  /** `task.location`: recorded only under `includeTaskLocation`. */
  get location(): { readonly line: number; readonly column: number } | undefined {
    const at = this.node.location
    if (at === null || !this.entities.locates(this.file)) return undefined
    return { line: at.line, column: at.column }
  }

  get module(): VitestTestModule {
    return this.entities.module(this.file)
  }

  get project(): VitestTestProject {
    return this.module.project
  }

  get parent(): VitestTestModule | VitestTestSuite {
    const parent = this.node.parentId === null ? undefined : this.file.nodes.get(this.node.parentId)
    if (parent === undefined || parent.type === 'file') return this.module
    const entity = this.entities.entity(this.file, parent)
    return entity instanceof VitestTestSuite ? entity : this.module
  }

  protected abstract get kind(): 'TestSuite' | 'TestCase'

  get task(): never {
    return notHosted(`${this.kind}.task`)
  }

  meta(): Readonly<Record<string, unknown>> {
    return this.node.meta
  }

  toTestSpecification(): never {
    return notHosted(`${this.kind}.toTestSpecification`)
  }

  protected get taskResult(): TaskResult | undefined {
    return this.file.results.get(this.node.id)
  }
}

/**
 * `TestSuite`: a `describe` block.
 * @public
 */
export class VitestTestSuite extends ReportedTask<SuiteTask> {
  readonly type = 'suite'

  protected get kind(): 'TestSuite' {
    return 'TestSuite'
  }

  get children(): VitestTestCollection {
    return collectionOf(this.entities, this.file, this.node.id)
  }

  get options(): Readonly<Record<string, unknown>> {
    const node = this.node
    return { each: node.each, concurrent: node.concurrent, shuffle: node.shuffle, mode: node.mode }
  }

  state(): 'pending' | 'passed' | 'failed' | 'skipped' {
    return stateOf(this.node.mode, this.taskResult?.state)
  }

  ok(): boolean {
    return this.state() !== 'failed'
  }

  errors(): readonly SerializedError[] {
    return this.taskResult?.errors ?? []
  }

  toJSON(): { readonly type: 'suite'; readonly fullName: string } {
    return { type: 'suite', fullName: this.fullName }
  }
}

/**
 * `TestCase`: a test.
 * @public
 */
export class VitestTestCase extends ReportedTask<TestTask> {
  readonly type = 'test'

  protected get kind(): 'TestCase' {
    return 'TestCase'
  }

  get tags(): readonly string[] {
    return this.node.tags
  }

  get options(): Readonly<Record<string, unknown>> {
    const node = this.node
    return {
      each: node.each,
      concurrent: node.concurrent,
      shuffle: false,
      retry: node.retry,
      repeats: node.repeats,
      mode: node.mode,
      timeout: node.timeoutMs,
      fails: node.expectFail,
      tags: node.tags,
    }
  }

  result(): VitestTestResult {
    const result = this.taskResult
    if (isSkipped(this.node, result)) {
      return { state: 'skipped', errors: undefined, note: result?.note }
    }
    if (result?.state === 'fail') return { state: 'failed', errors: result.errors }
    // A test that passed on a retry keeps the earlier attempts' errors (`task.result.errors`,
    // `cli/vitest-custom-reporter`'s `flaky`).
    if (result?.state === 'pass') {
      return {
        state: 'passed',
        errors: result.retryErrors.length > 0 ? result.retryErrors : undefined,
      }
    }
    return { state: 'pending', errors: undefined }
  }

  ok(): boolean {
    return this.result().state !== 'failed'
  }

  skipped(): boolean {
    return this.result().state === 'skipped'
  }

  annotations(): readonly VitestAnnotation[] {
    return this.file.annotations.get(this.node.id) ?? []
  }

  artifacts(): readonly unknown[] {
    return []
  }

  /** Provino runs no `bench`. */
  benchmarks(): readonly unknown[] {
    return []
  }

  diagnostic(): VitestTestDiagnostic | undefined {
    const result = this.taskResult
    if (result === undefined || isSkipped(this.node, result)) return undefined
    const retryCount = this.file.retries.get(this.node.id) ?? 0
    return {
      slow: result.durationMs > this.entities.slowTestThreshold,
      heap: undefined,
      duration: result.durationMs,
      startTime: result.startTime,
      retryCount,
      repeatCount: result.repeatIndex,
      flaky: retryCount > 0 && result.state === 'pass',
    }
  }

  toJSON(): { readonly type: 'test'; readonly fullName: string } {
    return { type: 'test', fullName: this.fullName }
  }
}
