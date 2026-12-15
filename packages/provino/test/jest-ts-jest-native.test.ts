// A project whose transform names ts-jest runs through Provino's own pipeline by default, and
// `provino jest` gives the results real Jest 30.5.2 gave with real ts-jest 29.4.15 on the same
// project (`ts-jest/*`, recorded by the harness with `jestTypeScript: "ts-jest"`). The differences
// are declared: each is asserted by its divergence id and pins both sides, so it fails when either
// moves or the two agree.
import assert from 'node:assert/strict'
import { mkdir, readdir, rm, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { afterAll, describe, it } from 'provino'
import type { Json } from './mask.ts'
import { FIXTURES, loadFixture } from './recorded.ts'
import {
  type CachedTransform,
  linkEnvironments,
  packageDir,
  provinoOn,
  type RecordedRun,
  runFixture,
  WORK,
} from './recorded-run.ts'

const PARENT = join(WORK, 'jest-ts-jest-native')
const TS_JEST = createRequire(join(FIXTURES, 'x.js')).resolve('ts-jest')
const RESULTS = '.harness-out/jest.json'

const rule = '^.+\\.[cm]?[tj]sx?$'
const config = { transform: { [rule]: [TS_JEST, { tsconfig: '<rootDir>/tsconfig.json' }] } }

/**
 * ts-jest finds its TypeScript from the project, and a file Provino hands back to it needs the 5.9
 * the recordings were made with: this package's own is 7, which has no compiler API for ts-jest.
 */
async function linkTypeScript(): Promise<void> {
  await linkEnvironments(PARENT)
  const link = join(PARENT, 'node_modules', 'typescript')
  await rm(link, { force: true })
  await symlink(packageDir('typescript'), link)
  // A whole rule kept for ts-jest type-checks every file, so its types have to resolve.
  for (const name of ['@jest/globals', '@types/node']) {
    const target = join(PARENT, 'node_modules', name)
    await mkdir(dirname(target), { recursive: true })
    await rm(target, { force: true })
    await symlink(packageDir(name), target)
  }
}

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

/** Every `location.column` in a results document, in order (DV146 below). */
function columns(value: Json | null | undefined, out: unknown[] = []): unknown[] {
  if (Array.isArray(value)) for (const item of value) columns(item, out)
  else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'location' && typeof item === 'object' && item !== null && 'column' in item) {
        out.push(Reflect.get(item, 'column'))
      } else columns(item, out)
    }
  }
  return out
}

/** The document with each `location.column` removed, and no other `column`. */
function withoutColumns(value: unknown, atLocation = false): unknown {
  if (Array.isArray(value)) return value.map((item) => withoutColumns(item))
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !(atLocation && key === 'column'))
        .map(([key, item]) => [key, withoutColumns(item, key === 'location')]),
    )
  }
  return value
}

/** Where Jest puts a test's location under ts-jest: the paren of `(0, globals_1.test)(…)` (DV146). */
const JEST_COLUMN = 5

/** Where a file of the fixture ran, by the files its transform cache holds. */
interface Routes {
  /** Files Provino compiled itself. */
  readonly native: readonly string[]
  /** Files ts-jest compiled: the stand-in's fallback notes, and the whole rule kept. */
  readonly tsJest: readonly string[]
}

const NAMELESS = '<unnamed>'

/** Which files went native and which went back to ts-jest, from the run's transform cache. */
function routesOf(transforms: readonly CachedTransform[]): Routes {
  const native = new Set<string>()
  const tsJest = new Set<string>()
  for (const entry of transforms) {
    const file = entry.file ?? NAMELESS
    // ts-jest's own output is CommonJS; a note says a guard sent the file back.
    if (entry.fallback !== null || entry.format === 'cjs') tsJest.add(file)
    else native.add(file)
  }
  return { native: [...native].sort(), tsJest: [...tsJest].sort() }
}

/**
 * Holds every capture to the golden's, but for the one column every test of a file that imports
 * `test` from `@jest/globals` has (DV146): Jest's call position under ts-jest's
 * `(0, globals_1.test)(…)` emit is the call's paren, column 5; Provino's own compile leaves the
 * call where it is, the callee's start, column 1; a test file that went back to ts-jest agrees
 * with Jest. Each column is asserted exactly, so the difference is declared and not skipped.
 */
function sameButColumns(id: string, run: RecordedRun, routes: Routes): void {
  const golden = run.fixture.golden.observed?.json?.[RESULTS]
  const ours = run.json[RESULTS]
  assert.deepEqual(
    withoutColumns(ours),
    withoutColumns(golden),
    `${id}: results differ from Jest's`,
  )
  const theirs = columns(golden)
  const mine = columns(ours)
  assert.equal(mine.length, theirs.length)
  assert.ok(theirs.length > 0, `${id}: the recording has no test location`)
  const testFile = `${id.slice('ts-jest/'.length)}.test.ts`
  const native = routes.native.includes(testFile)
  assert.ok(native || routes.tsJest.includes(testFile), `${id}: ${testFile} ran through neither`)
  for (const [index, column] of mine.entries()) {
    assert.equal(theirs[index], JEST_COLUMN, `${id}: Jest's column`)
    if (native) {
      assert.equal(column, 1, `${id}: DV146: Provino's column`)
      assert.notEqual(column, theirs[index], `${id}: DV146: the two agree`)
    } else assert.equal(column, JEST_COLUMN, `${id}: ts-jest's own column`)
  }
  assert.equal(run.code, run.fixture.golden.observed?.exitCode, `${id}: exit code`)
}

/**
 * Per fixture, which files Provino compiled and which went back to ts-jest: by a guard (a const
 * enum imported as a value, decorator metadata over an enum, `export =`, a merged namespace, a
 * standard decorator) or because the whole rule is kept (`esModuleInterop` off) or the file is
 * ts-jest's own to stringify. A run where ts-jest handled everything fails the native rows.
 */
const SAME: Readonly<Record<string, Routes>> = {
  'allowjs-off': { native: ['allowjs-off.test.ts', 'dep.ts'], tsJest: [] },
  basics: { native: ['lib.ts', 'view.tsx'], tsJest: ['basics.test.ts'] },
  'const-enum-cross-file': {
    native: [],
    tsJest: ['const-enum-cross-file.test.ts', 'use.ts'],
  },
  'declare-const-enum-dts': { native: ['declare-const-enum-dts.test.ts'], tsJest: ['use.ts'] },
  'decorator-metadata': {
    native: ['decorator-metadata.test.ts', 'meta.ts', 'mode.ts'],
    tsJest: ['service.ts'],
  },
  'esmoduleinterop-off': { native: [], tsJest: [NAMELESS, 'esmoduleinterop-off.test.ts'] },
  'export-equals': { native: ['export-equals.test.ts'], tsJest: ['thing.ts'] },
  'namespace-merge': { native: ['namespace-merge.test.ts'], tsJest: ['merged.ts'] },
  'stack-frame': { native: ['stack-frame.test.ts', 'thrower.ts'], tsJest: [] },
  'stage3-decorators': { native: ['stage3-decorators.test.ts'], tsJest: ['calc.ts'] },
  'stringify-content': { native: ['stringify-content.test.ts'], tsJest: [NAMELESS] },
  'target-default': { native: ['target-default.test.ts'], tsJest: [] },
  'ts-jest-env': { native: ['ts-jest-env.test.ts'], tsJest: [] },
}

/** The fixtures of the declared differences below, with where each file ran. */
const DECLARED: Readonly<Record<string, Routes>> = {
  'type-error': { native: ['type-error.test.ts'], tsJest: [] },
  'cycle-tdz': { native: ['a.ts', 'b.ts', 'cycle-tdz.test.ts'], tsJest: [] },
  interop: { native: ['esm.ts', 'interop.test.ts'], tsJest: [] },
  'hoist-factory-scope': { native: ['hoist-factory-scope.test.ts'], tsJest: [] },
}

describe('ts-jest rule run by Provino, against Jest 30.5.2 with ts-jest 29.4.15', () => {
  it('holds every ts-jest/* recording, each once', async () => {
    const recorded = (await readdir(join(FIXTURES, 'ts-jest'))).sort()
    assert.deepEqual([...Object.keys(SAME), ...Object.keys(DECLARED)].sort(), recorded)
  })

  for (const [name, routes] of Object.entries(SAME)) {
    const id = `ts-jest/${name}`
    it(`${id}: Jest's results`, async () => {
      await linkTypeScript()
      const run = await provinoOn(id, { parent: PARENT, config })
      assert.deepEqual(routesOf(run.transforms), routes, `${id}: where each file ran`)
      sameButColumns(id, run, routes)
    })
  }
})

interface FileOutcome {
  readonly status: string
  readonly message: string
  readonly tests: readonly (readonly [title: string, status: string])[]
}

/** The one test file's status, message and each test's status in a results document. */
function outcomeOf(results: Json | null | undefined): FileOutcome {
  assert.ok(typeof results === 'object' && results !== null && !Array.isArray(results))
  const files = Reflect.get(results, 'testResults')
  assert.ok(Array.isArray(files) && files.length === 1)
  const [file] = files as Record<string, Json>[]
  assert.ok(file !== undefined)
  const tests = (file.assertionResults as Record<string, Json>[]).map(
    (test) => [String(test.title), String(test.status)] as const,
  )
  return { status: String(file.status), message: String(file.message), tests }
}

/** Runs a fixture and reads both sides: the golden's and Provino's exit code and file outcome. */
async function bothSides(name: string) {
  const id = `ts-jest/${name}`
  await linkTypeScript()
  const run = await provinoOn(id, { parent: PARENT, config })
  const observed = run.fixture.golden.observed
  return {
    golden: { code: observed?.exitCode, ...outcomeOf(observed?.json?.[RESULTS]) },
    provino: { code: run.code, ...outcomeOf(run.json[RESULTS]) },
    routes: routesOf(run.transforms),
  }
}

describe('the declared differences from ts-jest, each by its id', () => {
  it('DV260: a type error fails the file under ts-jest and is not reported by Provino', async () => {
    const { golden, provino, routes } = await bothSides('type-error')
    assert.deepEqual(routes, DECLARED['type-error'])
    assert.equal(golden.code, 1)
    assert.equal(golden.status, 'failed')
    assert.match(golden.message, /TS2322/)
    assert.deepEqual(golden.tests, [])
    assert.equal(provino.code, 0)
    assert.equal(provino.status, 'passed')
    assert.doesNotMatch(provino.message, /TS2322/)
    assert.deepEqual(provino.tests, [['never runs', 'passed']])
  })

  it('DV261: a read in an import cycle sees undefined under ts-jest and the dead zone under Provino', async () => {
    const { golden, provino, routes } = await bothSides('cycle-tdz')
    assert.deepEqual(routes, DECLARED['cycle-tdz'])
    assert.equal(golden.code, 0)
    assert.deepEqual(golden.tests, [
      ['a cyclic read during evaluation sees the unset export', 'passed'],
    ])
    assert.equal(provino.code, 1)
    assert.equal(provino.status, 'failed')
    assert.match(provino.message, /Cannot access 'value' before initialization/)
    assert.deepEqual(provino.tests, [])
  })

  it('DV267: jest.spyOn on a CommonJS namespace import throws under ts-jest and works under Provino', async () => {
    const { golden, provino, routes } = await bothSides('interop')
    assert.deepEqual(routes, DECLARED.interop)
    const title = 'jest.spyOn on a CommonJS namespace import throws'
    assert.equal(golden.code, 0)
    assert.deepEqual(
      golden.tests.find(([name]) => name === title),
      [title, 'passed'],
    )
    assert.equal(provino.code, 1)
    assert.deepEqual(
      provino.tests.find(([name]) => name === title),
      [title, 'failed'],
    )
    assert.match(provino.message, /did not throw/)
    // The other five tests of the file agree.
    assert.deepEqual(
      provino.tests.filter(([name]) => name !== title),
      golden.tests.filter(([name]) => name !== title),
    )
  })

  it('DV265: a mock factory is checked by neither, so one reading a name declared below it runs', async () => {
    const { golden, provino, routes } = await bothSides('hoist-factory-scope')
    assert.deepEqual(routes, DECLARED['hoist-factory-scope'])
    const { routes: _golden, ...ours } = provino
    assert.deepEqual(ours, golden)
    assert.equal(ours.code, 0)
    assert.deepEqual(ours.tests, [['the factory reads a function declared below it', 'passed']])
  })
})

describe('the opt-out key in the nearest package.json', () => {
  async function withManifest(text: string) {
    const fixture = await loadFixture('ts-jest/type-error')
    await linkTypeScript()
    return runFixture(
      {
        ...fixture,
        manifest: {
          ...fixture.manifest,
          files: { jest: { ...fixture.manifest.files?.jest, 'package.json': text } },
        },
      },
      { parent: PARENT, config },
    )
  }

  it('"provino": { "tsJest": "run" } keeps ts-jest, so the type error fails the file as the recording has it', async () => {
    const run = await withManifest('{"provino":{"tsJest":"run"}}')
    assert.equal(run.code, 1)
    assert.match(outcomeOf(run.json[RESULTS]).message, /TS2322/)
  })

  it('"native" is the default', async () => {
    const run = await withManifest('{"provino":{"tsJest":"native"}}')
    assert.equal(run.code, 0)
  })

  it('any other value is refused before a file runs', async () => {
    const run = await withManifest('{"provino":{"tsJest":"always"}}')
    assert.equal(run.code, 1)
    assert.match(
      run.raw.stderr,
      /package\.json: "provino": \{ "tsJest": "native" \| "run" \} cannot be "always"/,
    )
    assert.equal(run.json[RESULTS], null)
  })
})
