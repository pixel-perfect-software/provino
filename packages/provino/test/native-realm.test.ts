// A native project can name the realm tier on Provino's node environment: each test file then runs
// in a vm context of its own, with its own `Array` and the worker's `Buffer` (as the Jest dialect's
// default tier gives a file). A Jest-dialect `provino.config` that names no `isolation` takes the
// dialect's default tier per environment: `realm` on node, and `registry` on Provino's own jsdom and
// happy-dom, which run in the worker's realm only (a config naming `realm` for one is refused), so
// such a project runs rather than failing its config.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'provino'
import { run } from './node-entry.ts'
import { Collect, nativeProject, projectPids, QUIET_ENV, viewOfNormalized } from './support.ts'

/** The key this file stores the worker's `Array` and `Buffer` under before a run. */
const GUARD = '__nativeRealmGuard'

const REALM_CONFIG = "export default { include: ['tests/**/*.test.ts'], isolation: 'realm' }\n"

/** A test file that reads its realm against the worker's values stored under `GUARD`. */
function realmFile(name: string): string {
  return [
    "import { test } from 'provino'",
    'const g = globalThis as Record<string, unknown>',
    `const worker = g.${GUARD} as { Array: unknown; Buffer: unknown } | undefined`,
    `test("${name}: Array is the worker's: " + String(Array === worker?.Array), () => {})`,
    `test("${name}: Buffer is the worker's: " + String(Buffer === worker?.Buffer), () => {})`,
    'const seen = g.leftBehind',
    `g.leftBehind = '${name}'`,
    `test('${name}: an earlier file left a global: ' + String(seen !== undefined), () => {})`,
    '',
  ].join('\n')
}

describe('a native node project at the realm tier', () => {
  it("runs each file in a context of its own: its own Array, the worker's Buffer, no global left over", async () => {
    const dir = await nativeProject(
      { 'tests/a.test.ts': realmFile('a'), 'tests/b.test.ts': realmFile('b') },
      REALM_CONFIG,
    )
    const outputFile = join(dir, 'results.json')
    const stderr = new Collect()
    const global = globalThis as Record<string, unknown>
    global[GUARD] = { Array, Buffer }
    try {
      const result = await run({
        config: join(dir, 'provino.config.mjs'),
        pool: 'inline',
        reporters: [['normalized-json', { outputFile }]],
        stdout: new Collect(),
        stderr,
        env: QUIET_ENV,
      })
      expect(result.exitCode, stderr.text).toBe(0)
    } finally {
      delete global[GUARD]
    }
    expect(global.leftBehind).toBeUndefined()
    const view = viewOfNormalized(await readFile(outputFile, 'utf8'))
    expect([...view.files].map(([file, entry]) => [file, entry.status, [...entry.tests]])).toEqual(
      ['a', 'b'].map((name) => [
        `tests/${name}.test.ts`,
        'passed',
        [
          [`${name}: Array is the worker's: false`, 'passed'],
          [`${name}: Buffer is the worker's: true`, 'passed'],
          [`${name}: an earlier file left a global: false`, 'passed'],
        ],
      ]),
    )
  })
})

/** A test file that checks its console is untouched, then writes onto it and never restores it. */
function consoleFile(name: string): string {
  return [
    "import { test } from 'provino'",
    'const own = console as unknown as Record<string, unknown>',
    "const replaced = String(own.warn !== undefined && 'stubbedBy' in (own.warn as object))",
    "const marked = String('marker' in console)",
    `test('${name}: an earlier file replaced console.warn: ' + replaced, () => {})`,
    `test('${name}: an earlier file marked the console: ' + marked, () => {})`,
    `own.warn = Object.assign(() => {}, { stubbedBy: '${name}' })`,
    `own.marker = '${name}'`,
    '',
  ].join('\n')
}

describe("each file's own console", () => {
  for (const isolation of ['registry', 'realm'] as const) {
    it(`gives each file a new console at the ${isolation} tier: what one file writes onto it stays there`, async () => {
      const dir = await nativeProject(
        { 'tests/a.test.ts': consoleFile('a'), 'tests/b.test.ts': consoleFile('b') },
        `export default { include: ['tests/**/*.test.ts'], isolation: '${isolation}' }\n`,
      )
      const outputFile = join(dir, 'results.json')
      const stderr = new Collect()
      const result = await run({
        config: join(dir, 'provino.config.mjs'),
        pool: 'forks',
        maxWorkers: 1,
        reporters: [['normalized-json', { outputFile }]],
        stdout: new Collect(),
        stderr,
        env: QUIET_ENV,
      })
      expect(result.exitCode, stderr.text).toBe(0)
      const view = viewOfNormalized(await readFile(outputFile, 'utf8'))
      expect([...view.files].map(([file, entry]) => [file, [...entry.tests]])).toEqual(
        ['a', 'b'].map((name) => [
          `tests/${name}.test.ts`,
          [
            [`${name}: an earlier file replaced console.warn: false`, 'passed'],
            [`${name}: an earlier file marked the console: false`, 'passed'],
          ],
        ]),
      )
    })
  }
})

/** Runs `files` in a Jest-dialect `provino.config` on `environment` with no `isolation`, inline. */
async function runJestDialect(
  environment: string,
  files: Readonly<Record<string, string>>,
): Promise<{ readonly exitCode: number; readonly stderr: string; readonly results: string }> {
  const config = `export default { dialect: 'jest', include: ['tests/**/*.test.ts'], environment: '${environment}' }\n`
  const dir = await nativeProject(files, config)
  const outputFile = join(dir, 'results.json')
  const stderr = new Collect()
  const global = globalThis as Record<string, unknown>
  global[GUARD] = { Array, Buffer }
  try {
    const result = await run({
      config: join(dir, 'provino.config.mjs'),
      pool: 'inline',
      reporters: [['normalized-json', { outputFile }]],
      stdout: new Collect(),
      stderr,
      env: QUIET_ENV,
    })
    return {
      exitCode: result.exitCode,
      stderr: stderr.text,
      results: await readFile(outputFile, 'utf8'),
    }
  } finally {
    delete global[GUARD]
  }
}

/** The statuses of a run's tests, by title, in one file. */
function testsOf(results: string): unknown[] {
  return [...viewOfNormalized(results).files].map(([file, entry]) => [
    file,
    entry.status,
    [...entry.tests],
  ])
}

describe("a Jest-dialect provino.config takes the dialect's default tier per environment", () => {
  it("runs on node at realm: the file's own Array, the worker's Buffer", async () => {
    const ended = await runJestDialect('node', {
      'tests/a.test.ts': [
        `const worker = (globalThis as Record<string, unknown>).${GUARD} as { Array: unknown; Buffer: unknown } | undefined`,
        'test("Array is the worker\'s: " + String(Array === worker?.Array), () => {})',
        'test("Buffer is the worker\'s: " + String(Buffer === worker?.Buffer), () => {})',
        '',
      ].join('\n'),
    })
    expect(ended.exitCode, ended.stderr).toBe(0)
    expect(testsOf(ended.results)).toEqual([
      [
        'tests/a.test.ts',
        'passed',
        [
          ["Array is the worker's: false", 'passed'],
          ["Buffer is the worker's: true", 'passed'],
        ],
      ],
    ])
  })

  it("runs on Provino's own jsdom at registry, not refused as realm (CONFIG_UNSUPPORTED)", async () => {
    const ended = await runJestDialect('jsdom', {
      'tests/a.test.ts': "test('has a document: ' + String(typeof document), () => {})\n",
    })
    expect(ended.stderr).not.toContain('CONFIG_UNSUPPORTED')
    expect(ended.exitCode, ended.stderr).toBe(0)
    expect(testsOf(ended.results)).toEqual([
      ['tests/a.test.ts', 'passed', [['has a document: object', 'passed']]],
    ])
  })
})

describe('native projects at the realm tier share their workers, by tier alone', () => {
  it('two realm projects on forks at maxWorkers 1: one worker serves both', async () => {
    const pids = await projectPids(`export default { projects: [
      { name: 'a', root: 'a', include: ['*.test.ts'], isolation: 'realm' },
      { name: 'b', root: 'b', include: ['*.test.ts'], isolation: 'realm' },
    ] }\n`)
    const all = new Set([...(pids.get('a') ?? []), ...(pids.get('b') ?? [])])
    expect(all.size).toBe(1)
  })
})
