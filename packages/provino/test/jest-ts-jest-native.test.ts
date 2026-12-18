// A project whose transform names ts-jest runs through Provino's own pipeline by default, and
// `provino jest` gives the results real Jest 30.5.2 gave with real ts-jest 29.4.15 on the same
// project (`ts-jest/*`, recorded by the harness with `jestTypeScript: "ts-jest"`). The differences
// are declared: each is asserted by its divergence id and pins both sides, so it fails when either
// moves or the two agree.
import assert from 'node:assert/strict'
import { mkdir, readdir, rm, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, it } from 'provino'
import type { Json } from './mask.ts'
import { FIXTURES, loadFixture } from './recorded.ts'
import {
  assertMatchesGolden,
  type CachedTransform,
  linkEnvironments,
  packageDir,
  provinoOn,
  RESULTS,
  type RecordedRun,
  runFixture,
  WORK,
} from './recorded-run.ts'

const PARENT = join(WORK, 'jest-ts-jest-native')
const TS_JEST = createRequire(join(FIXTURES, 'x.js')).resolve('ts-jest')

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

beforeAll(linkTypeScript)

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

/**
 * The columns Jest recorded for a `.each` test file, whose tests sit at their call and not at the
 * `(0, globals_1.test)(…)` paren: by fixture and file, in order. Provino's own compile keeps the
 * `.each` call where it is, so a file of this list that ran native has the same columns.
 */
const EACH_COLUMNS: Readonly<Record<string, Readonly<Record<string, readonly number[]>>>> = {
  'ts-jest/each-function-literal': {
    'each-function-literal.test.ts': [42, 42, 38, 7, 2, 2],
  },
  'ts-jest/each-function-reference': {
    'function-in-quiet-column.test.ts': [12, 12, 12],
    'literal-table.test.ts': [17, 17, 17, 17, 17, 17],
    'mapped-table.test.ts': [18, 18, 18, 18],
    'named-describe.test.ts': [19],
    'named-pretty.test.ts': [22, 22],
    'named-tagged.test.ts': [2],
    'positional-columns.test.ts': [12, 12],
  },
}

/**
 * A tagged-template `.each` call: Jest has the test at the line the template closes on (8), Provino's
 * compile at the line of the template's last interpolation (7), with the same column. Each file's
 * `line:column` of every test, on both sides, by fixture and file; the rest of the results must
 * still equal Jest's.
 */
const TAGGED_LOCATIONS: Readonly<
  Record<
    string,
    Readonly<
      Record<string, { readonly jest: readonly string[]; readonly provino: readonly string[] }>
    >
  >
> = {
  'ts-jest/each-function-reference': {
    'named-tagged.test.ts': { jest: ['8:2'], provino: ['7:2'] },
  },
}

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

/** The document with each test's `location` removed from the files named, which a declared difference pins apart. */
function withoutLocations(value: unknown, files: ReadonlySet<string>): unknown {
  if (files.size === 0 || typeof value !== 'object' || value === null) return value
  const results: unknown = Reflect.get(value, 'testResults')
  if (!Array.isArray(results)) return value
  return {
    ...value,
    testResults: results.map((file: Record<string, unknown>) => {
      const name = String(file.name)
      const tests: unknown = file.assertionResults
      if (!files.has(name.slice(name.lastIndexOf('/') + 1)) || !Array.isArray(tests)) return file
      return {
        ...file,
        assertionResults: tests.map((test: Record<string, unknown>) => ({
          ...test,
          location: null,
        })),
      }
    }),
  }
}

/** The `testResults` of a results document: one entry per test file. */
function testFilesOf(results: Json | null | undefined): Json[] {
  assert.ok(typeof results === 'object' && results !== null && !Array.isArray(results))
  const files = Reflect.get(results, 'testResults')
  assert.ok(Array.isArray(files))
  return files as Json[]
}

/** The `line:column` of every test of one file in a results document. */
function linesOf(results: Json | null | undefined, file: string): string[] {
  const entry = testFilesOf(results).find((candidate) => {
    const name = String((candidate as Record<string, Json>).name)
    return name.slice(name.lastIndexOf('/') + 1) === file
  }) as Record<string, Json> | undefined
  assert.ok(entry !== undefined, `${file}: not in the results`)
  return (entry.assertionResults as Record<string, Json>[]).map((test) => {
    const location = test.location as Record<string, Json>
    return `${location.line}:${location.column}`
  })
}

/** Every `location.column` of each test file in a results document, by the file's name. */
function columnsByFile(results: Json | null | undefined): Map<string, unknown[]> {
  const byFile = new Map<string, unknown[]>()
  for (const file of testFilesOf(results)) {
    assert.ok(typeof file === 'object' && file !== null && !Array.isArray(file))
    const name = String(Reflect.get(file, 'name'))
    byFile.set(name.slice(name.lastIndexOf('/') + 1), columns(file))
  }
  return byFile
}

/**
 * Holds every capture to the golden's, but for the one column every test of a native file that
 * imports `test` from `@jest/globals` has (DV146): Jest's call position under ts-jest's
 * `(0, globals_1.test)(…)` emit is the call's paren, column 5; Provino's own compile leaves the
 * call where it is, the callee's start, column 1; a test file that went back to ts-jest agrees
 * with Jest. Each column is asserted exactly per file, so the difference is declared and not skipped.
 */
function sameButColumns(id: string, run: RecordedRun, routes: Routes): void {
  const golden = run.fixture.golden.observed?.json?.[RESULTS]
  const ours = run.json[RESULTS]
  const tagged = new Set(Object.keys(TAGGED_LOCATIONS[id] ?? {}))
  assert.deepEqual(
    withoutLocations(withoutColumns(ours), tagged),
    withoutLocations(withoutColumns(golden), tagged),
    `${id}: results differ from Jest's`,
  )
  const theirs = columnsByFile(golden)
  const mine = columnsByFile(ours)
  assert.ok(theirs.size > 0, `${id}: the recording has no test file`)
  assert.deepEqual([...mine.keys()], [...theirs.keys()], `${id}: the test files`)
  for (const [file, jest] of theirs) {
    const where = `${id}/${file}`
    const native = routes.native.includes(file)
    assert.ok(native || routes.tsJest.includes(file), `${where}: ran through neither`)
    assert.ok(jest.length > 0, `${where}: the recording has no test location`)
    const declared = EACH_COLUMNS[id]?.[file]
    assert.deepEqual(
      jest,
      declared ?? jest.map(() => JEST_COLUMN),
      `${where}: the recorded columns`,
    )
    const own = mine.get(file) ?? []
    const pinned = TAGGED_LOCATIONS[id]?.[file]
    if (pinned !== undefined) {
      assert.ok(native, `${where}: a pinned tagged template runs native`)
      assert.deepEqual(linesOf(golden, file), pinned.jest, `${where}: Jest's location`)
      assert.deepEqual(linesOf(ours, file), pinned.provino, `${where}: Provino's location`)
      assert.deepEqual(own, jest, `${where}: the column is Jest's`)
    } else if (!native || declared !== undefined) {
      // ts-jest compiled the test file, or Provino kept the `.each` call where Jest has it.
      assert.deepEqual(own, jest, `${where}: columns differ from Jest's`)
    } else {
      assert.deepEqual(
        own,
        jest.map(() => 1),
        `${where}: DV146: Provino's columns`,
      )
      assert.notDeepEqual(own, jest, `${where}: DV146: the two agree`)
    }
  }
  assert.equal(run.code, run.fixture.golden.observed?.exitCode, `${id}: exit code`)
}

/**
 * Per fixture, which files Provino compiled and which went back to ts-jest: by a guard (a const
 * enum imported as a value, decorator metadata over an enum, `export =`, a merged namespace, a
 * standard decorator, code above an import, a function literal in a `.each` table, a title that can
 * print a function's source over a table that may hold one), because the
 * whole rule is kept (`esModuleInterop` off), or because the file is ts-jest's own to stringify.
 * A run where ts-jest handled everything fails the native rows.
 */
const SAME: Readonly<Record<string, Routes>> = {
  'allowjs-off': { native: ['allowjs-off.test.ts', 'dep.ts'], tsJest: [] },
  basics: { native: ['lib.ts', 'view.tsx'], tsJest: ['basics.test.ts'] },
  'code-before-import': {
    native: ['first.ts', 'reads-flag.ts', 'second.ts', 'trail.ts'],
    tsJest: ['code-before-import.test.ts'],
  },
  'const-enum-cross-file': {
    native: [],
    tsJest: ['const-enum-cross-file.test.ts', 'use.ts'],
  },
  'declare-const-enum-dts': { native: ['declare-const-enum-dts.test.ts'], tsJest: ['use.ts'] },
  'decorator-metadata': {
    native: ['decorator-metadata.test.ts', 'meta.ts', 'mode.ts'],
    tsJest: ['service.ts'],
  },
  'each-function-literal': { native: ['lib.ts'], tsJest: ['each-function-literal.test.ts'] },
  'each-function-reference': {
    native: [
      'function-in-quiet-column.test.ts',
      'literal-table.test.ts',
      'named-describe.test.ts',
      'named-pretty.test.ts',
      'named-tagged.test.ts',
      'positional-columns.test.ts',
    ],
    tsJest: ['mapped-table.test.ts'],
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
  const files = testFilesOf(results)
  assert.ok(files.length === 1)
  const [file] = files as Record<string, Json>[]
  assert.ok(file !== undefined)
  const tests = (file.assertionResults as Record<string, Json>[]).map(
    (test) => [String(test.title), String(test.status)] as const,
  )
  return { status: String(file.status), message: String(file.message), tests }
}

/** What a declared difference reads of a results document: the file's status and tests. */
function seen(
  results: unknown,
  pattern: RegExp,
): { status: string; tests: FileOutcome['tests']; matches: boolean } {
  const outcome = outcomeOf(results as Json)
  return { status: outcome.status, tests: outcome.tests, matches: pattern.test(outcome.message) }
}

/** Runs a fixture on Provino, with the routes its files took held to `DECLARED`. */
async function declaredRun(name: string): Promise<RecordedRun> {
  const id = `ts-jest/${name}`
  const run = await provinoOn(id, { parent: PARENT, config })
  assert.deepEqual(routesOf(run.transforms), DECLARED[name], `${id}: where each file ran`)
  return run
}

describe('the declared differences from ts-jest, each by its id', () => {
  const results = `json:${RESULTS}`

  it('DV260: a type error fails the file under ts-jest and is not reported by Provino', async () => {
    const run = await declaredRun('type-error')
    const view = (capture: unknown) => seen(capture, /TS2322/)
    assertMatchesGolden('ts-jest/type-error', run, {
      declared: {
        exitCode: { golden: 1, provino: 0, reason: 'ts-jest type-checks, Provino does not' },
        [results]: {
          golden: { status: 'failed', tests: [], matches: true },
          provino: { status: 'passed', tests: [['never runs', 'passed']], matches: false },
          reason: 'the diagnostic fails the file under ts-jest only',
          view,
        },
      },
    })
  })

  it('DV261: a read in an import cycle sees undefined under ts-jest and the dead zone under Provino', async () => {
    const run = await declaredRun('cycle-tdz')
    const view = (capture: unknown) => seen(capture, /Cannot access 'value' before initialization/)
    assertMatchesGolden('ts-jest/cycle-tdz', run, {
      declared: {
        exitCode: { golden: 0, provino: 1, reason: 'the cyclic read fails the file under Provino' },
        [results]: {
          golden: {
            status: 'passed',
            tests: [['a cyclic read during evaluation sees the unset export', 'passed']],
            matches: false,
          },
          provino: { status: 'failed', tests: [], matches: true },
          reason: 'CommonJS reads undefined; the module form meets the dead zone',
          view,
        },
      },
    })
  })

  it('DV267: jest.spyOn on a CommonJS namespace import throws under ts-jest and works under Provino', async () => {
    const run = await declaredRun('interop')
    const title = 'jest.spyOn on a CommonJS namespace import throws'
    const view = (capture: unknown) => {
      const { tests, matches } = seen(capture, /did not throw/)
      return { title: tests.find(([name]) => name === title), matches }
    }
    assertMatchesGolden('ts-jest/interop', run, {
      declared: {
        exitCode: {
          golden: 0,
          provino: 1,
          reason: 'the spy works, so the test that expects a throw fails',
        },
        [results]: {
          golden: { title: [title, 'passed'], matches: false },
          provino: { title: [title, 'failed'], matches: true },
          reason: 'a namespace import is a frozen object under ts-jest and a live one here',
          view,
        },
      },
    })
    // The other five tests of the file agree.
    const golden = outcomeOf(run.fixture.golden.observed?.json?.[RESULTS])
    const ours = outcomeOf(run.json[RESULTS])
    assert.deepEqual(
      ours.tests.filter(([name]) => name !== title),
      golden.tests.filter(([name]) => name !== title),
    )
  })

  it('DV265: a mock factory is checked by neither, so one reading a name declared below it runs', async () => {
    const run = await declaredRun('hoist-factory-scope')
    // Held by hand: the results also differ by the DV146 column, which no pin here declares.
    const golden = run.fixture.golden.observed
    assert.equal(run.code, golden?.exitCode)
    assert.deepEqual(outcomeOf(run.json[RESULTS]), outcomeOf(golden?.json?.[RESULTS]))
    assert.equal(run.code, 0)
    assert.deepEqual(outcomeOf(run.json[RESULTS]).tests, [
      ['the factory reads a function declared below it', 'passed'],
    ])
  })
})

describe('the opt-out key in the nearest package.json', () => {
  async function withManifest(text: string) {
    const fixture = await loadFixture('ts-jest/type-error')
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
