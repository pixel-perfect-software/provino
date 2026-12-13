// Native and Vitest projects stay as they are while the realm tier is built for the Jest dialect. (a)
// Their resolved policies, and the isolation tier each project gets, are held to a snapshot taken
// before the realm tier: any change to them is a change to this file's snapshot, made on purpose.
// (b, c) Under `registry` a test file runs in the worker's own realm, so the `Array` a test sees
// is the one this file stored on the global before the run, on the inline pool (this process).
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { vitestDialect } from '@provino/dialect-vitest'
import type { Dialect } from '@provino/types'
import { describe, expect, it } from 'provino'
import { run } from './node-entry.ts'
import {
  Collect,
  NATIVE_CONFIG,
  NATIVE_JSDOM_CONFIG,
  nativeProject,
  QUIET_ENV,
  spawnCli,
  viewOfNormalized,
} from './support.ts'

/** `resolveRun`, loaded by URL (an internal of this package, as `projects.test.ts` loads its own). */
const { resolveRun } = (await import(
  new URL('../src/internal/run-setup.ts', import.meta.url).href
)) as {
  resolveRun(options: {
    readonly config: string
    readonly cwd: string
    readonly ci: boolean
    readonly env: Readonly<Record<string, string | undefined>>
    readonly dialects: readonly Dialect[]
  }): Promise<{ readonly project: { readonly isolation: unknown; readonly policy: unknown } }>
}

/** The checkout's `packages/` directory, as a `file:` URL. */
const PACKAGES = new URL('../../', import.meta.url).href

/** `value` with every `file:` URL into this checkout's packages made package-relative. */
function packageRelative(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.startsWith(PACKAGES) ? value.slice(PACKAGES.length) : value
  }
  if (Array.isArray(value)) return value.map(packageRelative)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, packageRelative(entry)]),
    )
  }
  return value
}

const VITEST_CONFIG = "export default { dialect: 'vitest', include: ['tests/**/*.test.ts'] }\n"

/** A project's isolation tier and policy as `run()` resolves them, with no CI and no environment. */
async function resolved(config: string): Promise<unknown> {
  const dir = await nativeProject({}, config)
  const { project } = await resolveRun({
    config: join(dir, 'provino.config.mjs'),
    cwd: dir,
    ci: false,
    env: {},
    dialects: [vitestDialect],
  })
  return packageRelative({ isolation: project.isolation, policy: project.policy })
}

describe('the native and Vitest projects resolve as before the realm tier', () => {
  it('a native project', async () => {
    expect(await resolved(NATIVE_CONFIG)).toMatchSnapshot()
  })

  it('a native jsdom project resolves to the same policy', async () => {
    expect(await resolved(NATIVE_JSDOM_CONFIG)).toEqual(await resolved(NATIVE_CONFIG))
  })

  it('a Vitest project', async () => {
    expect(await resolved(VITEST_CONFIG)).toMatchSnapshot()
  })
})

/** The key this file stores the worker's `Array` under before a run. */
const GUARD = '__realmGuardArray'

/** A test file that passes when its `Array` is the worker's, as stored under `GUARD`. */
function guardFile(from: string): string {
  return [
    `import { test } from '${from}'`,
    `test('sees the worker\\'s Array', () => {`,
    `  if (Array !== (globalThis as Record<string, unknown>).${GUARD}) {`,
    "    throw new Error('the test file runs in a realm of its own')",
    '  }',
    '})',
    '',
  ].join('\n')
}

/** Runs the project `config` in band with the worker's `Array` stored under `GUARD`. */
async function runGuarded(config: string, from: string): Promise<void> {
  const dir = await nativeProject({ 'tests/guard.test.ts': guardFile(from) }, config)
  const outputFile = join(dir, 'results.json')
  const stderr = new Collect()
  const global = globalThis as Record<string, unknown>
  global[GUARD] = Array
  try {
    const result = await run({
      config: join(dir, 'provino.config.mjs'),
      pool: 'inline',
      reporters: [['normalized-json', { outputFile }]],
      stdout: new Collect(),
      stderr,
      env: QUIET_ENV,
      dialects: [vitestDialect],
    })
    expect(result.exitCode, stderr.text).toBe(0)
  } finally {
    delete global[GUARD]
  }
  const view = viewOfNormalized(await readFile(outputFile, 'utf8'))
  expect([...view.files].map(([file, entry]) => [file, entry.status, [...entry.tests]])).toEqual([
    ['tests/guard.test.ts', 'passed', [["sees the worker's Array", 'passed']]],
  ])
}

describe("a test file under registry runs in the worker's realm", () => {
  it('a native node project', async () => {
    await runGuarded(NATIVE_CONFIG, 'provino')
  })

  it('a native jsdom project', async () => {
    await runGuarded(NATIVE_JSDOM_CONFIG, 'provino')
  })

  it('a Vitest project', async () => {
    await runGuarded(VITEST_CONFIG, 'vitest')
  })
})

/** Two native projects, two files each, run on one forked worker: each file notes its process. */
async function registryPids(): Promise<Map<string, Set<number>>> {
  const file = (project: string): string =>
    [
      "import { appendFileSync } from 'node:fs'",
      "import { join } from 'node:path'",
      "import { test } from 'provino'",
      "test('notes its process', () => {",
      `  appendFileSync(join(process.cwd(), 'pids.jsonl'), JSON.stringify({ project: '${project}', pid: process.pid }) + '\\n')`,
      '})',
      '',
    ].join('\n')
  const dir = await nativeProject(
    {
      'a/a1.test.ts': file('a'),
      'a/a2.test.ts': file('a'),
      'b/b1.test.ts': file('b'),
      'b/b2.test.ts': file('b'),
    },
    `export default { projects: [
      { name: 'a', root: 'a', include: ['*.test.ts'] },
      { name: 'b', root: 'b', include: ['*.test.ts'] },
    ] }\n`,
  )
  const ended = await spawnCli(
    ['run', '--config', join(dir, 'provino.config.mjs'), '--pool', 'forks', '--maxWorkers', '1'],
    { cwd: dir },
  )
  expect(ended.code, ended.stderr).toBe(0)
  const lines = (await readFile(join(dir, 'pids.jsonl'), 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { project: string; pid: number })
  expect(lines.length).toBe(4)
  const pids = new Map<string, Set<number>>()
  for (const { project, pid } of lines) pids.set(project, (pids.get(project) ?? new Set()).add(pid))
  return pids
}

describe('native projects below the realm tier keep workers of their own', () => {
  it('two registry projects on forks at maxWorkers 1: a worker per project, as before', async () => {
    const pids = await registryPids()
    const a = [...(pids.get('a') ?? [])]
    const b = [...(pids.get('b') ?? [])]
    expect(a.length).toBe(1)
    expect(b.length).toBe(1)
    expect(a[0]).not.toBe(b[0])
  })
})
