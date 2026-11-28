// B25g, T11.16: a custom reporter module under `provino vitest` gets Vitest 5.0.5's hooks in Vitest's
// order with the reported tasks' members, held to `cli/vitest-custom-reporter` (the module logs
// every hook with selected fields), alone and beside `default` and `json`.
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'provino'
import { type Json, normalizedJson } from './mask.ts'
import { provinoVitest, withVitestFixture } from './vitest-recorded.ts'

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
    const result = results.get(String(value.fullName)) ?? {}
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
      await mkdir(join(root, '.harness-out'), { recursive: true })
      const ended = await provinoVitest(fixture, root)
      expect(ended.code, ended.stderr).toBe(fixture.golden.observed?.exitCode)
      expect(await hooksOf(root)).toEqual(
        declaredBatching(fixture.golden.observed?.json?.[LOG] as unknown as Log),
      )
    })
  })

  it('cli/vitest-custom-reporter: beside default and json, and an object reporter', async () => {
    await withVitestFixture('cli/vitest-custom-reporter', async (fixture, root) => {
      await mkdir(join(root, '.harness-out'), { recursive: true })
      // An object in the config is a reporter too: it writes the run's end reason.
      await writeFile(
        join(root, 'vitest.config.ts'),
        [
          "import { writeFileSync } from 'node:fs'",
          `export default { root: ${JSON.stringify(root)}, test: { globals: true, include: ['**/*.test.ts'], reporters: [['./log-reporter.ts', { label: 'first' }], 'default', ['json', { outputFile: '.harness-out/vitest.json' }], { onTestRunEnd(_m, _e, reason) { writeFileSync(${JSON.stringify(join(root, '.harness-out', 'reason.txt'))}, reason) } }] } }`,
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
})
