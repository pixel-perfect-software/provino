// `--reporter blob` and `--merge-reports` (T9.8), end to end: the shards of one run, merged, tell the
// reporters what one unsharded run does, under `provino run` and `provino jest`; Provino's own
// feature, so there is no recording to hold it to.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'provino'
import { nativeProject, once, runBin } from './support.ts'

const SRC: Readonly<Record<string, string>> = {
  'src/shared.ts': 'export const twice = (n: number): number => (n > 0 ? n * 2 : 0)\n',
  'src/a.ts':
    "import { twice } from './shared.ts'\nexport const a = (n: number): number => twice(n) + 1\n",
  'src/b.ts':
    'export function b(n: number): string {\n  if (n > 1) return "big"\n  return "small"\n}\n',
  'src/c.ts': 'export const c = (): number => 3\n',
  'src/unloaded.ts': 'export function nobody(): number {\n  return 4\n}\n',
}

const FILES: Readonly<Record<string, string>> = {
  ...SRC,
  'tests/a.test.ts': "import { a } from '../src/a.ts'\ntest('a', () => { expect(a(1)).toBe(3) })\n",
  'tests/b.test.ts':
    "import { b } from '../src/b.ts'\ntest('big', () => { expect(b(2)).toBe('big') })\ntest.skip('skipped', () => {})\n",
  'tests/c.test.ts':
    "import { c } from '../src/c.ts'\ntest('c breaks', () => { expect(c()).toBe(4) })\n",
  'tests/d.test.ts':
    "import { twice } from '../src/shared.ts'\ndescribe('d', () => { test('twice', () => { expect(twice(2)).toBe(4) }); test('zero', () => { expect(twice(0)).toBe(0) }) })\n",
  'tests/e.test.ts': "test('e', () => { expect(1).toBe(1) })\n",
  'tests/f.test.ts': "test.todo('later')\ntest('f', () => { expect('x').toBe('x') })\n",
}

/** The same project with no failing file, for the runs that must pass. */
const PASSING: Readonly<Record<string, string>> = {
  ...FILES,
  'tests/c.test.ts': "import { c } from '../src/c.ts'\ntest('c', () => { expect(c()).toBe(3) })\n",
}

function nativeConfig(coverage: Readonly<Record<string, unknown>>): string {
  return `export default { include: ['tests/**/*.test.ts'], globals: true, coverage: ${JSON.stringify(coverage)} }\n`
}

function jestConfig(threshold: unknown): string {
  return JSON.stringify({
    testMatch: ['**/tests/**/*.test.ts'],
    collectCoverageFrom: ['src/**/*.ts'],
    coverageProvider: 'babel',
    coverageReporters: ['json'],
    ...(threshold === undefined ? {} : { coverageThreshold: { global: threshold } }),
  })
}

/** Timings, and nothing else, differ between an unsharded run and its merge. */
const TIMED = new Set([
  'startedAt',
  'durationMs',
  'duration',
  'startTime',
  'endTime',
  'perfStats',
  'runtime',
  'env',
  'slow',
  'startAt',
])

function untimed(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(untimed)
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !TIMED.has(key))
        .map(([key, item]) => [key, untimed(item)]),
    )
  }
  return value
}

async function readJson(dir: string, file: string): Promise<unknown> {
  return JSON.parse(await readFile(join(dir, file), 'utf8'))
}

/** Jest's `--json` lists files in the order they ended; a run's shards end them in none in particular. */
function byName(results: unknown): unknown {
  const run = untimed(results) as { testResults: { name: string }[] }
  return { ...run, testResults: run.testResults.toSorted((x, y) => (x.name < y.name ? -1 : 1)) }
}

const SHARDS = [1, 2, 3, 4] as const

interface Way {
  /** The command and what it reads its project from. */
  readonly command: readonly string[]
  /** What the command adds to write the run's `json` report to `file`. */
  readonly json: (file: string) => readonly string[]
  readonly blob: readonly string[]
  readonly coverageFlag: string
  readonly shard: (index: number) => string
  /** Where the coverage reporters wrote, from the project. */
  readonly coverage: string
  readonly read: (dir: string, file: string) => Promise<unknown>
}

const WAYS: Readonly<Record<'run' | 'jest', Way>> = {
  run: {
    command: ['run', '--config', 'provino.config.mjs', '--maxWorkers', '2'],
    json: (file) => ['--reporter', 'json', '--outputFile', file],
    blob: ['--reporter', 'blob'],
    coverageFlag: '--coverage',
    shard: (index) => `--shard=${index}/4`,
    coverage: 'coverage/coverage-final.json',
    read: async (dir, file) => untimed(await readJson(dir, file)),
  },
  jest: {
    command: ['jest', '--config', 'jest.config.json', '--ci', '--maxWorkers=2'],
    json: (file) => ['--json', `--outputFile=${file}`],
    blob: ['--reporters=blob'],
    coverageFlag: '--coverage',
    shard: (index) => `--shard=${index}/4`,
    coverage: 'coverage/coverage-final.json',
    read: async (dir, file) => byName(await readJson(dir, file)),
  },
}

async function project(
  way: 'run' | 'jest',
  files: Readonly<Record<string, string>>,
  coverage: { readonly thresholds?: Readonly<Record<string, number>> } = {},
) {
  return nativeProject(
    { ...files, 'jest.config.json': jestConfig(coverage.thresholds) },
    nativeConfig({
      include: ['src/**/*.ts'],
      reporters: ['json'],
      provider: 'istanbul',
      ...(coverage.thresholds === undefined ? {} : { thresholds: { global: coverage.thresholds } }),
    }),
  ).then((dir) => ({ dir, way: WAYS[way] }))
}

function run(dir: string, args: readonly string[]): ReturnType<typeof runBin> {
  return runBin('source', args, { cwd: dir })
}

describe('--reporter blob and --merge-reports', () => {
  for (const name of ['run', 'jest'] as const) {
    describe(`provino ${name}`, () => {
      test('4 merged shards give the json report, and the coverage, of one unsharded run', async () => {
        const { dir, way } = await project(name, FILES)
        const one = await run(dir, [...way.command, ...way.json('one.json'), way.coverageFlag])
        assert.equal(one.status, 1, `${one.stdout}\n${one.stderr}`)
        const coverageOne = await readJson(dir, way.coverage)
        await rm(join(dir, 'coverage'), { recursive: true })

        for (const index of SHARDS) {
          const shard = await run(dir, [
            ...way.command,
            way.shard(index),
            ...way.blob,
            '--blob-dir',
            'blobs',
            way.coverageFlag,
          ])
          // A shard fails for its own failing file only.
          assert.ok(shard.status === 0 || shard.status === 1, shard.stderr)
          assert.equal(
            existsSync(join(dir, 'coverage')),
            false,
            'a blob run writes no coverage report',
          )
        }
        assert.deepEqual(
          (await readdir(join(dir, 'blobs'))).toSorted(),
          SHARDS.map((index) => `blob-${index}-of-4.jsonl`),
        )

        const merged = await run(dir, [
          ...way.command,
          '--merge-reports=blobs',
          ...way.json('merged.json'),
          way.coverageFlag,
        ])
        assert.equal(merged.status, one.status, `${merged.stdout}\n${merged.stderr}`)
        assert.deepEqual(await way.read(dir, 'merged.json'), await way.read(dir, 'one.json'))
        assert.deepEqual(await readJson(dir, way.coverage), coverageOne)
      })

      test('the merge runs no test, and a bare --merge-reports reads blob-report', async () => {
        const { dir, way } = await project(name, PASSING)
        for (const index of SHARDS) {
          const shard = await run(dir, [...way.command, way.shard(index), ...way.blob])
          assert.equal(shard.status, 0, shard.stderr)
        }
        // The tests are gone: only the blobs can say they passed.
        await rm(join(dir, 'tests'), { recursive: true })
        const merged = await run(dir, [...way.command, '--merge-reports'])
        assert.equal(merged.status, 0, `${merged.stdout}\n${merged.stderr}`)
        assert.match(merged.stderr, /Tests:\s+.*\d+ passed/)
      })

      test('a threshold the shards alone would miss is the merge’s to check', async () => {
        const { dir, way } = await project(name, PASSING, {
          thresholds: { statements: 100 },
        })
        const args = [...way.command, way.coverageFlag]
        const one = await run(dir, args)
        assert.equal(one.status, 1, `${one.stdout}\n${one.stderr}`)
        for (const index of SHARDS) {
          const shard = await run(dir, [...args, way.shard(index), ...way.blob])
          assert.equal(shard.status, 0, `shard ${index}: ${shard.stderr}`)
        }
        const merged = await run(dir, [...args, '--merge-reports'])
        assert.equal(merged.status, 1, `${merged.stdout}\n${merged.stderr}`)
        assert.equal(merged.stderr.includes('threshold'), one.stderr.includes('threshold'))
      })
    })
  }

  describe('refuses what is not the shards of one run', () => {
    const way = WAYS.run
    /** The four shards of a passing run, made once; each test starts from a copy of their blobs. */
    const made = once(async () => {
      const { dir } = await project('run', PASSING)
      for (const index of SHARDS) {
        const shard = await run(dir, [...way.command, way.shard(index), ...way.blob])
        assert.equal(shard.status, 0, shard.stderr)
      }
      await cp(join(dir, 'blob-report'), join(dir, 'pristine'), { recursive: true })
      return dir
    })

    async function fresh(): Promise<string> {
      const dir = await made()
      await rm(join(dir, 'blob-report'), { recursive: true, force: true })
      await cp(join(dir, 'pristine'), join(dir, 'blob-report'), { recursive: true })
      return dir
    }

    async function merge(
      dir: string,
      directory = 'blob-report',
    ): Promise<{ status: number | null; stderr: string }> {
      const ended = await run(dir, [...way.command, `--merge-reports=${directory}`])
      return { status: ended.status, stderr: ended.stderr }
    }

    test('a missing shard', async () => {
      const dir = await fresh()
      await rm(join(dir, 'blob-report', 'blob-3-of-4.jsonl'))
      const ended = await merge(dir)
      assert.equal(ended.status, 2)
      assert.match(ended.stderr, /shard 3 of 4 is missing/)
    })

    test('a shard twice', async () => {
      const dir = await fresh()
      await cp(
        join(dir, 'blob-report', 'blob-2-of-4.jsonl'),
        join(dir, 'blob-report', 'blob.jsonl'),
      )
      const ended = await merge(dir)
      assert.equal(ended.status, 2)
      assert.match(ended.stderr, /two blobs are shard 2 of 4/)
    })

    test('a blob from another Provino version', async () => {
      const dir = await fresh()
      const file = join(dir, 'blob-report', 'blob-1-of-4.jsonl')
      const text = (await readFile(file, 'utf8')).replace(/"provino":"[^"]*"/, '"provino":"0.0.1"')
      await writeFile(file, text)
      const ended = await merge(dir)
      assert.equal(ended.status, 2)
      assert.match(ended.stderr, /written by Provino 0\.0\.1/)
    })

    test('a blob from another format, a cut-off blob and an empty directory', async () => {
      const dir = await fresh()
      const file = join(dir, 'blob-report', 'blob-4-of-4.jsonl')
      const text = await readFile(file, 'utf8')
      await writeFile(file, text.replace('"format":1', '"format":9'))
      assert.match((await merge(dir)).stderr, /blob format 9/)
      await writeFile(file, text.slice(0, text.lastIndexOf('["x"')))
      const cut = await merge(dir)
      assert.equal(cut.status, 2)
      assert.match(cut.stderr, /incomplete/)
      await mkdir(join(dir, 'empty'), { recursive: true })
      const none = await merge(dir, 'empty')
      assert.equal(none.status, 2)
      assert.match(none.stderr, /no blob reports/)
    })

    test('a merge that also writes a blob, and coverage the blobs do not hold', async () => {
      const dir = await fresh()
      const both = await run(dir, [...way.command, '--merge-reports', ...way.blob])
      assert.equal(both.status, 2)
      assert.match(both.stderr, /can not also write one/)
      const bare = await run(dir, [...way.command, '--merge-reports', way.coverageFlag])
      assert.equal(bare.status, 2)
      assert.match(bare.stderr, /the blobs hold none/)
    })
  })
})
