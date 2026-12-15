// What the built package loads for coverage (B23b, T1.10, T7.12): a run with coverage off loads no
// file of the `coverage` chunk in a worker or in the coordinator, and a run with `--coverage` does
// (the control, which must load every one of them). `exports.test.ts` holds the worker's file count.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'provino'
import { nativeProject, readLoadLogs, runBuilt, scratch, trackedProjects } from './support.ts'

const PACKAGE = fileURLToPath(new URL('..', import.meta.url))
const DIST = `${join(PACKAGE, 'dist')}/`

/**
 * The coverage files of the build, read from it so the list cannot go stale: the chunk the
 * `coverage` group of `tooling/packaging/src/umbrella.ts` emits (rolldown names a chunk after its
 * group), and every file of `dist/` (workers included) that imports that chunk statically, which
 * is each entry only coverage reaches. A file that a rename or a split leaves out is not claimed.
 */
function coverageFiles(): readonly string[] {
  const umbrella = readFileSync(
    join(PACKAGE, '..', '..', 'tooling', 'packaging', 'src', 'umbrella.ts'),
    'utf8',
  )
  const group = /name: '(coverage)',\s*test: COVERAGE/.exec(umbrella)?.[1]
  assert.ok(group, "umbrella.ts has no `name: 'coverage'` group")
  const chunk = `${group}.js`
  const files = [chunk]
  for (const dir of ['', 'worker/']) {
    for (const name of readdirSync(join(DIST, dir))) {
      if (!name.endsWith('.js') || name === chunk) continue
      const source = readFileSync(join(DIST, dir, name), 'utf8')
      const imports = [...source.matchAll(/^import [^\n]*? from "([^"]+)"/gm)].map((m) => m[1])
      if (imports.includes(`${dir === '' ? './' : '../'}${chunk}`)) files.push(`${dir}${name}`)
    }
  }
  return files
}

const COVERAGE_FILES = coverageFiles()

/**
 * The coverage files only the transform service's thread loads: its entry imports them with a
 * dynamic `import()`, and nothing else does. A project with no Jest transformer (a native one)
 * starts no service, so a native run cannot load them.
 */
const SERVICE_ONLY: readonly string[] = (() => {
  const thread = readFileSync(join(DIST, 'worker', 'transform-service.js'), 'utf8')
  return COVERAGE_FILES.filter((file) => thread.includes(`import("../${file}")`))
})()

const project = trackedProjects()

// The project has a Jest transformer, so a run starts the transform service: its thread loads
// the coverage filter itself (the workers and the coordinator get none), which only a project with
// a transformer reaches. A native project has no transformer, so it cannot load that one file.
async function builtProject(): Promise<string> {
  const { dir } = await project({
    'package.json':
      '{"type":"module","jest":{"testMatch":["**/*.test.js"],"transform":{"\\\\.js$":"<rootDir>/identity.cjs"}}}\n',
    'identity.cjs': 'module.exports = { process: (code) => ({ code }) }\n',
    'a.test.js': "test('one', () => { expect(1 + 1).toBe(2) })\n",
    'b.test.js': "test('two', () => { expect(2 + 2).toBe(4) })\n",
  })
  mkdirSync(join(dir, 'node_modules'))
  symlinkSync(PACKAGE, join(dir, 'node_modules', 'provino'), 'dir')
  return dir
}

type Load = readonly [main: string, file: string]

/** The `dist/` files each process of the built bin run `args` from `dir` loaded, with its main module. */
async function loadsOf(dir: string, args: readonly string[]): Promise<readonly Load[]> {
  const logs = scratch('provino-loads-')
  const run = runBuilt(args, {
    cwd: dir,
    preloads: ['load-recorder'],
    env: { PROVINO_LOAD_LOG: logs },
  })
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`)
  return readLoads(logs)
}

/** `loadsOf` for `provino jest --ci` on a project with two passing tests. */
async function distLoads(args: readonly string[]): Promise<readonly Load[]> {
  return loadsOf(await builtProject(), ['jest', '--ci', ...args])
}

/** The `dist/` files each process the log directory holds loaded, with that process's main module. */
function readLoads(logs: string): readonly Load[] {
  const loads: Load[] = []
  for (const { main, urls } of readLoadLogs(logs)) {
    for (const url of urls) {
      if (!url.startsWith('file://')) continue
      const path = fileURLToPath(url)
      if (path.startsWith(DIST)) loads.push([main, path.slice(DIST.length)])
    }
  }
  return loads
}

/** `distLoads` for `provino run` on a native project with one passing test. */
async function nativeDistLoads(args: readonly string[]): Promise<readonly Load[]> {
  const dir = await nativeProject(
    {
      'tests/a.test.ts':
        "import { expect, test } from 'provino'\ntest('one', () => { expect(1).toBe(1) })\n",
    },
    "export default { include: ['tests/**/*.test.ts'], coverage: { provider: 'istanbul', reporters: ['text-summary'] } }\n",
  )
  return loadsOf(dir, ['run', '--config', 'provino.config.mjs', '--maxWorkers', '1', ...args])
}

const covered = (loads: readonly Load[]): readonly Load[] =>
  loads.filter(([, file]) => COVERAGE_FILES.includes(file))

describe('the built package and coverage (T1.10)', () => {
  test('the coverage files only the service thread loads are the one the thread imports', () => {
    assert.deepEqual(
      SERVICE_ONLY.map((file) => file.replace(/\d*\.js$/, '')),
      ['node'],
    )
  })

  test('the coverage files are found in the build', () => {
    assert.ok(COVERAGE_FILES.length > 1, COVERAGE_FILES.join(', '))
    for (const file of COVERAGE_FILES) assert.ok(existsSync(join(DIST, file)), file)
  })

  test('a run without coverage loads no file of the coverage chunk in any process', async () => {
    const loads = await distLoads([])
    assert.ok(
      loads.some(([main]) => main.endsWith('worker/bootstrap.js')),
      'no worker was recorded',
    )
    assert.deepEqual(covered(loads), [])
  })

  test('a run with --coverage loads every one of them in some process (the control)', async () => {
    const loads = await distLoads(['--coverage', '--coverageReporters=text-summary'])
    const loaded = new Set(covered(loads).map(([, file]) => file))
    assert.deepEqual(
      COVERAGE_FILES.filter((file) => !loaded.has(file)),
      [],
    )
  })

  test('provino run without coverage loads none of them, with --coverage every one', async () => {
    const without = await nativeDistLoads([])
    assert.ok(
      without.some(([main]) => main.endsWith('worker/bootstrap.js')),
      'no worker was recorded',
    )
    assert.deepEqual(covered(without), [])
    const loaded = new Set(covered(await nativeDistLoads(['--coverage'])).map(([, file]) => file))
    assert.deepEqual(
      COVERAGE_FILES.filter((file) => !SERVICE_ONLY.includes(file) && !loaded.has(file)),
      [],
    )
  })
})
