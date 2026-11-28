// A custom reporter that logs every hook Vitest calls, in order, with selected fields of the
// objects it is given (B25g): the recording is the ground truth for the hook order and the shapes.
import { writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

// biome-ignore lint/suspicious/noExplicitAny: the reporter reads Vitest's objects without their types.
type Entity = Record<string, any>

export default class LogReporter {
  private readonly options: unknown
  private root = ''
  private readonly hooks: unknown[] = []
  private readonly logs: unknown[] = []

  constructor(options: unknown) {
    this.options = options
  }

  private rel(path: string): string {
    return relative(this.root, path)
  }

  private module(m: Entity): unknown {
    return {
      type: m.type,
      moduleId: this.rel(m.moduleId),
      relativeModuleId: m.relativeModuleId,
      state: m.state(),
      ok: m.ok(),
      project: m.project.name,
      children: [...m.children].map((c: Entity) => `${c.type}:${c.name}`),
      allTests: [...m.children.allTests()].map((c: Entity) => c.fullName),
      errors: m.errors().map((e: Entity) => e.message),
    }
  }

  private suite(s: Entity): unknown {
    return {
      type: s.type,
      name: s.name,
      fullName: s.fullName,
      location: s.location,
      state: s.state(),
      ok: s.ok(),
      parent: s.parent.type,
      module: s.module.relativeModuleId,
      mode: s.options.mode,
      children: [...s.children].map((c: Entity) => `${c.type}:${c.name}`),
      errors: s.errors().map((e: Entity) => e.message),
    }
  }

  private test(t: Entity): unknown {
    const result = t.result()
    const diagnostic = t.diagnostic()
    return {
      type: t.type,
      name: t.name,
      fullName: t.fullName,
      location: t.location,
      parent: t.parent.type,
      module: t.module.relativeModuleId,
      mode: t.options.mode,
      state: result.state,
      errors: result.errors?.map((e: Entity) => `${e.name}: ${e.message}`),
      ok: t.ok(),
      meta: t.meta(),
      annotations: t.annotations().map((a: Entity) => `${a.type}: ${a.message}`),
      retryCount: diagnostic?.retryCount,
      flaky: diagnostic?.flaky,
    }
  }

  private hook(name: string, value: unknown): void {
    this.hooks.push({ hook: name, ...(value === undefined ? {} : { value }) })
  }

  onInit(vitest: Entity): void {
    this.root = vitest.config.root
    this.hook('onInit', {
      rootIsCwd: vitest.config.root === process.cwd(),
      logger: typeof vitest.logger.log,
      options: this.options,
    })
  }

  onTestRunStart(specifications: readonly Entity[]): void {
    this.hook(
      'onTestRunStart',
      specifications.map((s) => ({ moduleId: this.rel(s.moduleId), project: s.project.name })),
    )
  }

  onTestModuleQueued(m: Entity): void {
    this.hook('onTestModuleQueued', this.module(m))
  }

  onTestModuleCollected(m: Entity): void {
    this.hook('onTestModuleCollected', this.module(m))
  }

  onTestModuleStart(m: Entity): void {
    this.hook('onTestModuleStart', this.module(m))
  }

  onTestModuleEnd(m: Entity): void {
    this.hook('onTestModuleEnd', this.module(m))
  }

  onTestSuiteReady(s: Entity): void {
    this.hook('onTestSuiteReady', this.suite(s))
  }

  onTestSuiteResult(s: Entity): void {
    this.hook('onTestSuiteResult', this.suite(s))
  }

  onTestCaseReady(t: Entity): void {
    this.hook('onTestCaseReady', this.test(t))
  }

  onTestCaseResult(t: Entity): void {
    this.hook('onTestCaseResult', this.test(t))
  }

  onHookStart(h: Entity): void {
    this.hook('onHookStart', {
      name: h.name,
      entity: `${h.entity.type}:${h.entity.name ?? h.entity.relativeModuleId}`,
    })
  }

  onHookEnd(h: Entity): void {
    this.hook('onHookEnd', {
      name: h.name,
      entity: `${h.entity.type}:${h.entity.name ?? h.entity.relativeModuleId}`,
    })
  }

  onTestCaseAnnotate(t: Entity, annotation: Entity): void {
    this.hook('onTestCaseAnnotate', {
      test: t.fullName,
      annotation: { type: annotation.type, message: annotation.message },
    })
  }

  onUserConsoleLog(log: Entity): void {
    this.logs.push({ content: log.content, type: log.type })
  }

  onTestRunEnd(modules: readonly Entity[], errors: readonly unknown[], reason: string): void {
    this.hook('onTestRunEnd', {
      modules: modules.map((m) => this.module(m)),
      errors: errors.length,
      reason,
    })
    writeFileSync(
      join(this.root, '.harness-out', 'hooks.json'),
      `${JSON.stringify({ hooks: this.hooks, logs: this.logs }, null, 2)}\n`,
    )
  }
}
