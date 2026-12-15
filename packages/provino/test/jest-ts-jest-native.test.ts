// A project whose transform names ts-jest runs through Provino's own pipeline by default, and
// `provino jest` gives the results real Jest 30.5.2 gave with real ts-jest 29.4.15 on the same
// project (`ts-jest/*`, recorded by the harness with `jestTypeScript: "ts-jest"`). The differences
// are declared: each is asserted by its divergence id and pins both sides, so it fails when either
// moves or the two agree.
import assert from 'node:assert/strict'
import { mkdir, rm, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { afterAll, describe, it } from 'provino'
import type { Json } from './mask.ts'
import { FIXTURES, loadFixture } from './recorded.ts'
import {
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
const RESULTS_KEY = `json:${RESULTS}`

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

/** The document with each `location.column` removed. */
function withoutColumns<T extends Json | null | undefined>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutColumns) as T
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        if (key === 'location' && typeof item === 'object' && item !== null && 'column' in item) {
          const { column: _column, ...rest } = item as Record<string, Json>
          return [key, rest]
        }
        return [key, withoutColumns(item as Json)]
      }),
    ) as T
  }
  return value
}

/**
 * Holds every capture to the golden's, but for the one column every test of a file that imports
 * `test` from `@jest/globals` has (DV146): Jest's call position under ts-jest's
 * `(0, globals_1.test)(…)` emit is the call's paren, ours the callee's start. Each column is asserted
 * to be exactly that pair of values, so the difference is declared and not skipped.
 */
function sameButColumns(id: string, run: RecordedRun): void {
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
  for (const [index, column] of mine.entries()) {
    assert.ok(
      column === theirs[index] || (column === 1 && typeof theirs[index] === 'number'),
      `${id}: DV146: a test's column is ${String(column)} where Jest has ${String(theirs[index])}`,
    )
  }
  assert.equal(run.code, run.fixture.golden.observed?.exitCode, `${id}: exit code`)
}

const SAME = [
  'allowjs-off',
  'basics',
  'const-enum-cross-file',
  'declare-const-enum-dts',
  'decorator-metadata',
  'esmoduleinterop-off',
  'export-equals',
  'namespace-merge',
  'stack-frame',
  'stage3-decorators',
  'stringify-content',
  'target-default',
  'ts-jest-env',
]

describe('ts-jest rule run by Provino, against Jest 30.5.2 with ts-jest 29.4.15', () => {
  for (const name of SAME) {
    const id = `ts-jest/${name}`
    it(`${id}: Jest's results`, async () => {
      await linkTypeScript()
      sameButColumns(id, await provinoOn(id, { parent: PARENT, config }))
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
  const files = results.testResults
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
  }
}

describe('the declared differences from ts-jest, each by its id', () => {
  it('DV260: a type error fails the file under ts-jest and is not reported by Provino', async () => {
    const { golden, provino } = await bothSides('type-error')
    assert.equal(golden.code, 1)
    assert.equal(golden.status, 'failed')
    assert.match(golden.message, /TS2322/)
    assert.equal(provino.code, 0)
    assert.equal(provino.status, 'passed')
    assert.doesNotMatch(provino.message, /TS2322/)
  })

  it('DV261: a read in an import cycle sees undefined under ts-jest and the dead zone under Provino', async () => {
    const { golden, provino } = await bothSides('cycle-tdz')
    assert.equal(golden.code, 0)
    assert.deepEqual(golden.tests, [
      ['a cyclic read during evaluation sees the unset export', 'passed'],
    ])
    assert.equal(provino.code, 1)
    assert.equal(provino.status, 'failed')
    assert.match(provino.message, /Cannot access 'value' before initialization/)
  })

  it('DV267: jest.spyOn on a CommonJS namespace import throws under ts-jest and works under Provino', async () => {
    const { golden, provino } = await bothSides('interop')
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
    const { golden, provino } = await bothSides('hoist-factory-scope')
    assert.deepEqual(provino, golden)
    assert.equal(provino.code, 0)
    assert.deepEqual(provino.tests, [['the factory reads a function declared below it', 'passed']])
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
    assert.equal(run.json[RESULTS], null)
  })
})
