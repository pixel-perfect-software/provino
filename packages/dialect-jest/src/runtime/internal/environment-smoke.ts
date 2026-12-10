// T8.5's smoke, run in a child process: set a Jest environment package up through the adapter for
// the realm `context` (the `realm` tier), make the observations the smoke tests read, tear it
// down, and print them as JSON. The class's global is the file's own vm context, and the worker's
// global must be untouched throughout.
//   node --conditions=provino-source environment-smoke.ts <entry path> [<testEnvironmentOptions JSON>]
import { isContext, runInContext } from 'node:vm'
import { jestEnvironment } from '../jest-environment.ts'
import { setupContext } from './setup-context.ts'

const [entry, optionsJson] = process.argv.slice(2)
if (entry === undefined) throw new Error('usage: environment-smoke.ts <entry> [options]')

const options = {
  module: entry,
  projectConfig: {
    rootDir: process.cwd(),
    cwd: process.cwd(),
    testEnvironment: entry,
    testEnvironmentOptions: optionsJson === undefined ? {} : JSON.parse(optionsJson),
    globals: { __SMOKE__: 1 },
    fakeTimers: {},
  },
}

const keys = (): readonly string[] => Reflect.ownKeys(globalThis).map(String)
const prepared = await jestEnvironment.prepare?.(options)
// Every descriptor read once before the baseline: V8 loads some of Node's lazy globals (undici's
// `fetch`) on the first descriptor read, which defines keys of their own (env-node's CLAUDE.md).
for (const key of Reflect.ownKeys(globalThis)) Object.getOwnPropertyDescriptor(globalThis, key)
const before = keys()
const instance = await jestEnvironment.setup(
  { ...setupContext('smoke.test.js', options, 'context'), processObject: 'per-file' },
  prepared,
)
const global = instance.global as unknown as Record<string, unknown>
const document = global.document as
  | {
      createElement(tag: string): { textContent: string; id: string }
      body: { appendChild(node: unknown): void }
      getElementById(id: string): { textContent: string } | null
      location?: { href: string }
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
const observed = {
  document: typeof global.document,
  dom,
  href: document?.location?.href ?? null,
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
  workerHasDocument: 'document' in globalThis,
  processIsCopy: global.process !== process,
}
const report = await instance.teardown()
const after = keys()
const leaked = after.filter((key) => !before.includes(key))
const missing = before.filter((key) => !after.includes(key))

process.stdout.write(`${JSON.stringify({ observed, report: report ?? null, leaked, missing })}\n`)
