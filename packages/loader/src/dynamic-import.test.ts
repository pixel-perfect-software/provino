// An `import()` the loader's rewrite never sees: one in code a CommonJS module compiles at run
// time (`eval`, `new Function`). Under --experimental-vm-modules the wrapper scripts carry the
// worker's import callback (`internal/dynamic-import.ts`), which loads through the registry of the
// file running now; without the flag Node refuses the call, as before. Node's flags are the
// process's, so each case runs the loader in a child and prints what it saw.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, expect, test } from 'provino'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function writeTree(files: Readonly<Record<string, string>>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-dynamic-import-')))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

const here = dirname(fileURLToPath(import.meta.url))

/** Two files' registries in turn; each calls the module's three loads and reports what it got. */
const CHILD = `
const { createLoader } = await import(${JSON.stringify(join(here, 'loader.ts'))})
const { neutralPolicy } = await import('@provino/policy')
const { createResolver } = await import('@provino/resolver')
const { createPipeline } = await import('@provino/transform')
const [root] = process.argv.slice(1)
const loader = createLoader({
  root,
  engine: 'runner',
  resolver: createResolver({ root, mappers: [], extensions: ['.ts', '.mjs', '.cjs'], tsconfig: false }),
  transformer: createPipeline({ root, typescript: 'oxc', tsconfig: false, hoist: null, cache: false }),
  policy: neutralPolicy.module,
})
const out = []
const settle = (promise) => promise.then((ns) => ({ count: ns.bump() }), (error) => ({ code: error.code ?? error.name }))
for (const file of ['a.test.ts', 'b.test.ts']) {
  const registry = loader.createFileRegistry(root + '/' + file, { tier: 'registry' })
  const loads = registry.require(root + '/loads.cjs')
  const viaEval = await settle(loads.viaEval())
  const again = await settle(loads.viaEval())
  out.push({ file, viaEval, again, viaFunction: await settle(loads.viaFunction(root + '/counter.mjs')), same: await loads.same().catch(() => null) })
  registry.dispose()
}
process.stdout.write(JSON.stringify(out))
`

const TREE = {
  'counter.mjs': 'export let count = 0\nexport function bump() { return ++count }\n',
  'loads.cjs': [
    'exports.viaEval = () => eval("import(\'./counter.mjs\')")',
    "exports.viaFunction = new Function('specifier', 'return import(specifier)')",
    'exports.same = async () => (await eval("import(\'./counter.mjs\')")) === (await eval("import(\'./counter.mjs\')"))',
    '',
  ].join('\n'),
  'a.test.ts': '',
  'b.test.ts': '',
}

function run(
  nodeFlags: readonly string[],
  script: string = CHILD,
  tree: Readonly<Record<string, string>> = TREE,
): unknown {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const child = spawnSync(
    process.execPath,
    [
      ...nodeFlags,
      '--no-warnings',
      '--conditions=provino-source',
      '--input-type=module',
      '-e',
      script,
      writeTree(tree),
    ],
    { cwd: join(here, '..'), encoding: 'utf8', timeout: 60_000, env },
  )
  assert.equal(child.status, 0, `the child failed (${child.status}): ${child.stderr}`)
  return JSON.parse(child.stdout)
}

test('under --experimental-vm-modules, import() in eval and new Function loads through the running file’s registry', () => {
  assert.deepEqual(run(['--experimental-vm-modules']), [
    // Relative to the module, one instance per registry, one namespace for one module.
    {
      file: 'a.test.ts',
      viaEval: { count: 1 },
      again: { count: 2 },
      viaFunction: { count: 3 },
      same: true,
    },
    {
      file: 'b.test.ts',
      viaEval: { count: 1 },
      again: { count: 2 },
      viaFunction: { count: 3 },
      same: true,
    },
  ])
})

test('without the flag, Node refuses such an import(), as it does with no loader', () => {
  const refused = { code: 'ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING' }
  const [first] = run([]) as readonly Record<string, unknown>[]
  assert.deepEqual(first?.viaEval, refused)
  assert.deepEqual(first?.viaFunction, refused)
})

/**
 * File A leaves an eval'd `import()` waiting on a promise, ends, and file B starts before it runs;
 * then a module's namespace read after one of its functions changed a binding, and on a second
 * `import()`.
 */
const LATE_CHILD = `
const { createLoader } = await import(${JSON.stringify(join(here, 'loader.ts'))})
const { neutralPolicy } = await import('@provino/policy')
const { createResolver } = await import('@provino/resolver')
const { createPipeline } = await import('@provino/transform')
const [root] = process.argv.slice(1)
const loader = createLoader({
  root,
  engine: 'runner',
  resolver: createResolver({ root, mappers: [], extensions: ['.ts', '.mjs', '.cjs'], tsconfig: false }),
  transformer: createPipeline({ root, typescript: 'oxc', tsconfig: false, hoist: null, cache: false }),
  policy: neutralPolicy.module,
})
const a = loader.createFileRegistry(root + '/a.test.ts', { tier: 'registry' })
const leaves = a.require(root + '/leaves.cjs')
const late = leaves.later()
a.dispose()
const b = loader.createFileRegistry(root + '/b.test.ts', { tier: 'registry' })
globalThis.fireLate()
const lateSide = await late
const own = b.require(root + '/side.cjs')
const counter = await b.require(root + '/leaves.cjs').counter()
b.dispose()
process.stdout.write(JSON.stringify({ sameInstance: lateSide.token === own.token, evaluations: globalThis.sideEvaluations, counter }))
`

const LATE_TREE = {
  'side.cjs':
    'globalThis.sideEvaluations = (globalThis.sideEvaluations ?? 0) + 1\nexports.token = {}\n',
  'counter.mjs': 'export let count = 0\nexport function bump() { return ++count }\n',
  'leaves.cjs': [
    // The reaction keeps the async context of the call that registered it: file A's.
    'exports.later = () => new Promise((resolve) => { globalThis.fireLate = resolve }).then(() => eval("import(\'./side.cjs\')"))',
    'exports.counter = async () => {',
    '  const m = await eval("import(\'./counter.mjs\')")',
    '  m.bump()',
    '  const afterBump = m.count',
    '  const again = (await eval("import(\'./counter.mjs\')")).count',
    '  return { afterBump, again }',
    '}',
    '',
  ].join('\n'),
  'a.test.ts': '',
  'b.test.ts': '',
}

test('an import() file A leaves behind loads through A’s own registry, never the next file’s', () => {
  const result = run(['--experimental-vm-modules'], LATE_CHILD, LATE_TREE) as Record<
    string,
    unknown
  >
  // A's (by then reset) registry evaluates side.cjs; B's own require evaluates it again.
  expect(result.sameInstance).toBe(false)
  expect(result.evaluations).toBe(2)
})

test('a namespace is read again on each import(), not between (Jest’s is live)', () => {
  const result = run(['--experimental-vm-modules'], LATE_CHILD, LATE_TREE) as Record<
    string,
    unknown
  >
  // Jest gives `afterBump: 1`: its namespace is a real module's. A synthetic module's bindings change
  // only when they are set, which the loader does at each import().
  expect(result.counter).toEqual({ afterBump: 0, again: 1 })
})
