// B25g, T11.16: a custom reporter module under `provino vitest` gets Vitest 5.0.5's hooks in Vitest's
// order with the reported tasks' members, held to `cli/vitest-custom-reporter` (the module logs
// every hook with selected fields), alone and beside `default` and `json`.
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'provino'
import { type Json, normalizedJson } from './mask.ts'
import { prepareOut, provinoVitest, withVitestFixture } from './vitest-recorded.ts'

const LOG = '.harness-out/hooks.json'

type Entry = { readonly hook: string; readonly value?: Readonly<Record<string, unknown>> }
type Log = { readonly hooks: readonly Entry[]; readonly logs: readonly unknown[] }

const RESULT_KEYS = ['state', 'ok', 'errors', 'retryCount', 'flaky'] as const

/**
 * The one declared difference (a DIVERGENCES entry): Vitest 5.0.5 sends a file's task updates to
 * the coordinator in batches and applies the whole batch before it calls the hooks for it, so in a
 * file this short every `onTestCaseReady` and `onTestSuiteReady` already sees the task's final
 * result. Provino calls each hook as its event comes, so a task that is ready is still pending.
 * Both sides are pinned: the golden's ready entry carries exactly its result entry's fields, and
 * Provino's carries a pending task's.
 */
function declaredBatching(golden: Log): Log {
  const results = new Map<string, Readonly<Record<string, unknown>>>()
  for (const entry of golden.hooks) {
    if (entry.hook === 'onTestCaseResult' || entry.hook === 'onTestSuiteResult') {
      results.set(String(entry.value?.fullName), entry.value ?? {})
    }
  }
  const hooks = golden.hooks.map((entry): Entry => {
    if (entry.hook !== 'onTestCaseReady' && entry.hook !== 'onTestSuiteReady') return entry
    const value = entry.value ?? {}
    if (value.mode === 'skip' || value.mode === 'todo') return entry
    // A test whose batch Vitest sent while it still ran (the retried one, the one that awaits
    // `annotate`) is pending on both sides; Vitest's may carry the running result's diagnostic.
    if (value.state === 'pending') {
      const running: Record<string, unknown> = { ...value }
      delete running.retryCount
      delete running.flaky
      return { hook: entry.hook, value: running }
    }
    const name = String(value.fullName)
    expect(results.has(name), `${entry.hook} ${name} has a result`).toBe(true)
    const result = results.get(name) ?? {}
    for (const key of RESULT_KEYS) expect(value[key], `${entry.hook} ${key}`).toEqual(result[key])
    const pending: Record<string, unknown> = { ...value, state: 'pending', ok: true }
    if (entry.hook === 'onTestCaseReady') {
      delete pending.errors
      delete pending.retryCount
      delete pending.flaky
    }
    return { hook: entry.hook, value: pending }
  })
  return { hooks, logs: golden.logs }
}

async function hooksOf(root: string): Promise<unknown> {
  const written = JSON.parse(await readFile(join(root, LOG), 'utf8')) as Json
  return normalizedJson(written, { roots: [root], timeKeys: [] })
}

describe('provino vitest custom reporters against Vitest 5.0.5', () => {
  it('cli/vitest-custom-reporter: the config names the module with options', async () => {
    await withVitestFixture('cli/vitest-custom-reporter', async (fixture, root) => {
      await prepareOut(root)
      const ended = await provinoVitest(fixture, root)
      expect(ended.code, ended.stderr).toBe(fixture.golden.observed?.exitCode)
      expect(await hooksOf(root)).toEqual(
        declaredBatching(fixture.golden.observed?.json?.[LOG] as unknown as Log),
      )
    })
  })

  it('cli/vitest-custom-reporter: beside default and json, and an object reporter', async () => {
    await withVitestFixture('cli/vitest-custom-reporter', async (fixture, root) => {
      await prepareOut(root)
      // An object in the config is a reporter too: it writes the run's end reason.
      await writeFile(
        join(root, 'vitest.config.ts'),
        [
          "import { writeFileSync } from 'node:fs'",
          `export default { root: ${JSON.stringify(root)}, test: { globals: true, includeTaskLocation: true, include: ['**/*.test.ts'], reporters: [['./log-reporter.ts', { label: 'first' }], 'default', ['json', { outputFile: '.harness-out/vitest.json' }], { onTestRunEnd(_m, _e, reason) { writeFileSync(${JSON.stringify(join(root, '.harness-out', 'reason.txt'))}, reason) } }] } }`,
          '',
        ].join('\n'),
      )
      const ended = await provinoVitest(fixture, root)
      expect(ended.code, ended.stderr).toBe(fixture.golden.observed?.exitCode)
      expect(await hooksOf(root)).toEqual(
        declaredBatching(fixture.golden.observed?.json?.[LOG] as unknown as Log),
      )
      expect((await stat(join(root, '.harness-out', 'vitest.json'))).isFile()).toBe(true)
      expect(await readFile(join(root, '.harness-out', 'reason.txt'), 'utf8')).toBe('failed')
    })
  })

  it('a reporter module that fails to load ends the run with its name and cause, exit 1', async () => {
    await withVitestFixture('cli/vitest-custom-reporter', async (fixture, root) => {
      await writeFile(
        join(root, 'vitest.config.ts'),
        `export default ${JSON.stringify({ root, test: { globals: true, include: ['**/*.test.ts'], reporters: ['./missing-reporter.ts'] } })}\n`,
      )
      const ended = await provinoVitest(fixture, root)
      expect(ended.code).toBe(1)
      expect(ended.stderr).toMatch(
        /^Error: Failed to load custom Reporter from \.\/missing-reporter\.ts\nCaused by: Error: Cannot find module /m,
      )
      expect(ended.stderr).not.toMatch(/^\s+at /m)
    })
  })
})
