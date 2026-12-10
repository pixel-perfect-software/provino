// B31 Phase 5's smoke for realm `context`, run in a child process: set a Jest environment package
// up through the adapter with `realm: 'context'`, make the observations the smoke test reads, tear
// it down, and print them as JSON. The worker's own global must be untouched throughout.
//   node --conditions=provino-source environment-smoke-context.ts <entry path>
import { isContext, runInContext } from 'node:vm'
import { jestEnvironment } from '../jest-environment.ts'
import { setupContext } from './setup-context.ts'

const [entry] = process.argv.slice(2)
if (entry === undefined) throw new Error('usage: environment-smoke-context.ts <entry>')

const options = {
  module: entry,
  projectConfig: {
    rootDir: process.cwd(),
    cwd: process.cwd(),
    testEnvironment: entry,
    testEnvironmentOptions: {},
    globals: { __SMOKE__: 1 },
    fakeTimers: {},
  },
}

const keys = (): readonly string[] => Reflect.ownKeys(globalThis).map(String)
const prepared = await jestEnvironment.prepare?.(options)
for (const key of Reflect.ownKeys(globalThis)) Object.getOwnPropertyDescriptor(globalThis, key)
const before = keys()
const instance = await jestEnvironment.setup(
  { ...setupContext('smoke.test.js', options), realm: 'context', processObject: 'per-file' },
  prepared,
)
const global = instance.global as unknown as Record<string, unknown>
const document = global.document as
  | {
      createElement(tag: string): { textContent: string; id: string }
      body: { appendChild(node: unknown): void }
      getElementById(id: string): { textContent: string } | null
    }
  | undefined
let dom: string | null = null
if (document !== undefined) {
  const node = document.createElement('div')
  node.id = 'smoke'
  node.textContent = 'hello'
  document.body.appendChild(node)
  dom = document.getElementById('smoke')?.textContent ?? null
}
const workerHasDocument = 'document' in globalThis
const observed = {
  document: typeof global.document,
  dom,
  smokeGlobal: global.__SMOKE__ ?? null,
  edgeRuntime: typeof global.EdgeRuntime,
  instanceGlobalIsWorker: instance.global === globalThis,
  // The class's global is the context's own global, or the sandbox object it was made from (the
  // edge runtime's `global` is the latter).
  contextHoldsGlobal:
    instance.context !== undefined &&
    isContext(instance.context) &&
    (runInContext('this', instance.context) === instance.global ||
      instance.context === (instance.global as object)),
  consoleIsFiles: global.console === console,
  workerHasDocument,
  processIsCopy: global.process !== process,
}
const report = await instance.teardown()
const after = keys()

process.stdout.write(
  `${JSON.stringify({
    observed,
    report: report ?? null,
    leaked: after.filter((key) => !before.includes(key)),
    missing: before.filter((key) => !after.includes(key)),
  })}\n`,
)
