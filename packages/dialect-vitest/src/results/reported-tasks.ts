// The reported tasks a Vitest 5.0.5 reporter is handed (packages/vitest/src/node/reporters/reported-tasks.ts:
// `TestModule`, `TestSuite`, `TestCase`, `TestCollection`) and the `TestProject` they name, over the
// run state Provino folds from its events. One object per task for the whole run, as Vitest keeps
// them (a reporter may key a map by them). What Provino has no data for, or whose objects are
// Vitest's own (`task`, `viteEnvironment`), throws `VitestReporterHostError` naming the member.
import { join } from 'node:path'
import type { SerializedError, TaskId, TaskNode, TaskResult } from '@provino/types'
import { childrenOf, type FileState, isSkipped, type RunState, rootOf } from './run-state.ts'

/**
 * The code a `VitestReporterHostError` carries: the dialect's `VITEST_DIALECT_NOT_BUILT`.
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

  constructor(code: VitestReporterHostErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

/** Throws for a member `provino vitest` doesn't host. */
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
  | { readonly state: 'passed'; readonly errors: undefined }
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
 * The reported entities of one run, made once per task.
 * @internal
 */
export class ReportedEntities {
  readonly #state: RunState
  readonly #byId = new Map<TaskId, VitestTestModule | VitestTestSuite | VitestTestCase>()
  readonly #projects = new Map<string, VitestTestProject>()
  readonly #annotations = new Map<TaskId, unknown[]>()
  readonly #config: Readonly<Record<string, unknown>>
  readonly vitest: () => unknown

  constructor(state: RunState, config: Readonly<Record<string, unknown>>, vitest: () => unknown) {
    this.#state = state
    this.#config = config
    this.vitest = vitest
  }

  project(name: string): VitestTestProject {
    let project = this.#projects.get(name)
    if (project === undefined) {
      project = new VitestTestProject(name, this.#config, this.vitest)
      this.#projects.set(name, project)
    }
    return project
  }

  annotate(testId: TaskId, annotation: unknown): void {
    const list = this.#annotations.get(testId) ?? []
    list.push(annotation)
    this.#annotations.set(testId, list)
  }

  annotationsOf(testId: TaskId): readonly unknown[] {
    return this.#annotations.get(testId) ?? []
  }

  fileOf(fileId: TaskId): FileState | undefined {
    return this.#state.files.get(fileId)
  }

  rootOf(file: FileState): string {
    return rootOf(this.#state, file.info)
  }

  /** The entity of a task id, or `undefined` (`vitest.state.getReportedEntityById`). */
  byId(id: TaskId): VitestTestModule | VitestTestSuite | VitestTestCase | undefined {
    const known = this.#byId.get(id)
    if (known !== undefined) return known
    for (const file of this.#state.files.values()) {
      if (file.info.fileId === id) return this.module(file)
      const node = file.nodes.get(id)
      if (node !== undefined && node.type !== 'file') return this.entity(file, node)
    }
    return undefined
  }

  module(file: FileState): VitestTestModule {
    const known = this.#byId.get(file.info.fileId)
    if (known instanceof VitestTestModule) return known
    const made = new VitestTestModule(this, file)
    this.#byId.set(file.info.fileId, made)
    return made
  }

  entity(file: FileState, node: TaskNode): VitestTestModule | VitestTestSuite | VitestTestCase {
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
 * `TestProject`: `name`, `config` (the root, the project's name and the run-wide keys the
 * command resolved) and `vitest`; every other member throws.
 * @public
 */
export class VitestTestProject {
  readonly name: string
  readonly config: Readonly<Record<string, unknown>>
  readonly #vitest: () => unknown

  constructor(name: string, config: Readonly<Record<string, unknown>>, vitest: () => unknown) {
    this.name = name
    this.config = { ...config, name }
    this.#vitest = vitest
  }

  get vitest(): unknown {
    return this.#vitest()
  }

  get globalConfig(): Readonly<Record<string, unknown>> {
    return this.config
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
    return this.#entities.project(this.#file.info.project)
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

  state(): 'queued' | 'pending' | 'passed' | 'failed' | 'skipped' {
    const result = this.#file.result
    if (result === undefined) return 'pending'
    return stateOf(undefined, result.state)
  }

  ok(): boolean {
    return this.state() !== 'failed'
  }

  errors(): readonly SerializedError[] {
    return [...this.#file.collectErrors, ...(this.#file.result?.errors ?? [])]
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

  toJSON(): { readonly type: 'module'; readonly moduleId: string } {
    return { type: 'module', moduleId: this.moduleId }
  }
}

abstract class ReportedTask {
  protected readonly entities: ReportedEntities
  protected readonly file: FileState
  protected readonly node: TaskNode

  constructor(entities: ReportedEntities, file: FileState, node: TaskNode) {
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

  get location(): { readonly line: number; readonly column: number } | undefined {
    const at = this.node.location
    return at === null ? undefined : { line: at.line, column: at.column }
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

  get task(): never {
    return notHosted(`${this.constructor.name.replace('Vitest', '')}.task`)
  }

  meta(): Readonly<Record<string, unknown>> {
    return this.node.meta
  }

  protected get taskResult(): TaskResult | undefined {
    return this.file.results.get(this.node.id)
  }
}

/**
 * `TestSuite`: a `describe` block.
 * @public
 */
export class VitestTestSuite extends ReportedTask {
  readonly type = 'suite'

  get children(): VitestTestCollection {
    return collectionOf(this.entities, this.file, this.node.id)
  }

  get options(): Readonly<Record<string, unknown>> {
    const node = this.node
    return node.type === 'suite'
      ? { each: node.each, concurrent: node.concurrent, shuffle: node.shuffle, mode: node.mode }
      : { mode: node.mode }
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
export class VitestTestCase extends ReportedTask {
  readonly type = 'test'

  get options(): Readonly<Record<string, unknown>> {
    const node = this.node
    return node.type === 'test'
      ? {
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
      : { mode: node.mode }
  }

  result(): VitestTestResult {
    const result = this.taskResult
    if (isSkipped(this.node, result)) {
      return { state: 'skipped', errors: undefined, note: result?.note }
    }
    if (result?.state === 'fail') return { state: 'failed', errors: result.errors }
    if (result?.state === 'pass') return { state: 'passed', errors: undefined }
    return { state: 'pending', errors: undefined }
  }

  ok(): boolean {
    return this.result().state !== 'failed'
  }

  skipped(): boolean {
    return this.result().state === 'skipped'
  }

  annotations(): readonly unknown[] {
    return this.entities.annotationsOf(this.node.id)
  }

  artifacts(): readonly unknown[] {
    return []
  }

  diagnostic(): VitestTestDiagnostic | undefined {
    const result = this.taskResult
    if (result === undefined || isSkipped(this.node, result)) return undefined
    const retryCount = this.file.retries.get(this.node.id) ?? 0
    return {
      // Vitest's `slowTestThreshold` default (300 ms).
      slow: result.durationMs > 300,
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
