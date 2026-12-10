// A native project can name the realm tier on Provino's node environment: each test file then runs
// in a vm context of its own, with its own `Array` and the worker's `Buffer` (as the Jest dialect's
// default tier gives a file). A Jest-dialect `provino.config` takes the dialect's default tier per
// environment: `realm` on node, and `registry` on Provino's own jsdom and happy-dom, which run in the
// worker's realm only (a config naming `realm` for one is refused).
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { jestDialect } from '@provino/dialect-jest/internal/dialect'
import type { Dialect } from '@provino/types'
import { describe, expect, it } from 'provino'
import { run } from './node-entry.ts'
import { Collect, nativeProject, QUIET_ENV, viewOfNormalized } from './support.ts'

/** `resolveRun`, loaded by URL (an internal of this package, as `realm-native-guard.test.ts` does). */
const { resolveRun } = (await import(
  new URL('../src/internal/run-setup.ts', import.meta.url).href
)) as {
  resolveRun(options: {
    readonly config: string
    readonly cwd: string
    readonly ci: boolean
    readonly env: Readonly<Record<string, string | undefined>>
    readonly dialects: readonly Dialect[]
  }): Promise<{ readonly project: { readonly isolation: unknown } }>
}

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

/** The tier a Jest-dialect `provino.config` on `environment` resolves to, with no `isolation`. */
async function jestTier(environment: string): Promise<unknown> {
  const config = `export default { dialect: 'jest', include: ['tests/**/*.test.ts'], environment: '${environment}' }\n`
  const dir = await nativeProject({}, config)
  const { project } = await resolveRun({
    config: join(dir, 'provino.config.mjs'),
    cwd: dir,
    ci: false,
    env: {},
    dialects: [jestDialect],
  })
  return project.isolation
}

describe("a Jest-dialect provino.config takes the dialect's default tier per environment", () => {
  it('realm on node', async () => {
    expect(await jestTier('node')).toBe('realm')
  })

  it("registry on Provino's own jsdom and happy-dom, which run in the worker's realm only", async () => {
    expect(await jestTier('jsdom')).toBe('registry')
    expect(await jestTier('happy-dom')).toBe('registry')
  })
})
