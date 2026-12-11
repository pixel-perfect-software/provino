import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { HarnessError } from '@provino/harness'
import type { BenchResult } from '@provino/types'
import { describe, expect, test } from 'provino'
import {
  type CorpusHost,
  corpusCaches,
  corpusRun,
  corpusStatusParity,
  measureCorpusSuite,
  planCorpusSuite,
} from './corpus-suite.ts'
import type { ExecRequest } from './exec.ts'
import { fakeCorpusHost, fakeReport, fakeTree } from './internal/fake-corpus.ts'
import { scratch } from './internal/test-helpers.ts'
import { DRY_RUN_RUNNER } from './kill-check.ts'
import type { StatusParity } from './parity.ts'

describe('the caches a corpus suite lists', () => {
  test("Jest's are each project's cacheDirectory; Provino's are its results, transform and compile caches, none of them Jest's", () => {
    const caches = corpusCaches(
      [
        { rootDir: '/w/tree/packages/a', cacheDirectory: '/t/pvc-1/jest_1f5' },
        { rootDir: '/w/tree/packages/b', cacheDirectory: '/t/pvc-1/jest_1f5' },
        { rootDir: '/w/tree', cacheDirectory: '/w/tree/.jest-cache' },
      ],
      '/w/tree',
    )
    expect(caches.jest).toEqual([
      { kind: 'jest', path: '/t/pvc-1/jest_1f5' },
      { kind: 'jest', path: '/w/tree/.jest-cache' },
    ])
    expect(caches.provino.map((cache) => cache.path)).toEqual([
      '/w/tree/node_modules/.cache/provino',
      '/w/tree/packages/a/node_modules/.cache/provino',
      '/t/pvc-1/jest_1f5/provino',
      '/w/tree/packages/b/node_modules/.cache/provino',
      '/w/tree/.jest-cache/provino',
    ])
    expect(caches.provino.every((cache) => cache.kind === 'provino')).toBe(true)
    // A cold run of one runner must never empty the other's warm cache: no path is in both.
    const jest = new Set(caches.jest.map((cache) => cache.path))
    expect(caches.provino.some((cache) => jest.has(cache.path))).toBe(false)
  })
})

describe('the subjects of a corpus suite', () => {
  async function held(t: Parameters<typeof scratch>[0], dryRun: boolean) {
    const dir = await scratch(t, 'corpus-plan-')
    const host = fakeCorpusHost(dir)
    const { repo, subject } = await host.subject('swr')
    const tree = await host.hold(repo, subject, dryRun ? undefined : await host.prepareCandidate())
    return { dir, tree, projects: await tree.jestProjects() }
  }

  test("are the subject's own Jest, then provino jest at realm, each with the tree's whole environment", async (t) => {
    const { tree, projects } = await held(t, false)
    const subjects = planCorpusSuite(tree, projects, {
      configPath: 'jest.config.js',
      dryRun: false,
      repoRoot: '/',
    })
    expect(subjects.map((entry) => [entry.subject.runner, entry.subject.isolation])).toEqual([
      ['jest', 'runner-default'],
      ['provino:jest', 'realm'],
    ])
    const [jest, provino] = subjects
    expect(jest?.argv).toEqual(tree.jest.argv)
    expect(provino?.argv).toEqual(tree.provino?.argv)
    expect(subjects.every((entry) => entry.envOnly === true && entry.env === tree.env)).toBe(true)
    expect(subjects.every((entry) => entry.cwd === tree.cwd)).toBe(true)
    expect(jest?.subject.version).toBe('30.2.0')
    expect(provino?.subject.version).toBe('0.1.0-rc.9')
    expect(provino?.subject.configPath).toBe('jest.config.js')
    expect(provino?.subject.command).toMatch(/&& node .*provino\/dist\/cli\.js jest --ci\)$/)
    // Default workers: nothing the subject didn't pass.
    expect(subjects.some((entry) => entry.argv.some((arg) => /^(-w|--maxWorkers)/.test(arg)))).toBe(
      false,
    )
  })

  test('on a dry run are Jest twice, the second under the stand-in runner id at realm', async (t) => {
    const { tree, projects } = await held(t, true)
    const subjects = planCorpusSuite(tree, projects, {
      configPath: undefined,
      dryRun: true,
      repoRoot: '/',
    })
    expect(subjects.map((entry) => [entry.subject.runner, entry.subject.isolation])).toEqual([
      ['jest', 'runner-default'],
      [DRY_RUN_RUNNER, 'realm'],
    ])
    expect(subjects[1]?.argv).toEqual(tree.jest.argv)
  })

  test('without a candidate a real run is refused', async (t) => {
    const { tree, projects } = await held(t, true)
    expect(() =>
      planCorpusSuite(tree, projects, { configPath: undefined, dryRun: false, repoRoot: '/' }),
    ).toThrow(/no provino command/)
  })
})

describe('the parity a corpus suite reads', () => {
  test("is the R6 read's status parity over the tests it compared", () => {
    const parity = corpusStatusParity(fakeReport(90, 95, 100))
    expect(parity.referenceTests).toBe(95)
    expect(parity.statusMatched).toBe(90)
    expect(parity.ok).toBe(false)
    expect(corpusStatusParity(fakeReport(5, 5)).ok).toBe(true)
    expect(corpusStatusParity(fakeReport(0, 0, 10)).ok).toBe(false)
  })
})

/** Measures one corpus suite on a fake corpus and a fake exec that makes each runner's caches as it runs. */
async function measure(
  t: Parameters<typeof scratch>[0],
  host: (dir: string) => CorpusHost,
  options: { readonly dryRun?: boolean; readonly name?: string } = {},
) {
  const dir = await scratch(t, 'corpus-measure-')
  const name = options.name ?? 'swr'
  const { cwd, jestCache } = fakeTree(dir, name)
  const provinoCache = join(cwd, 'node_modules', '.cache', 'provino')
  const isProvino = (call: ExecRequest) =>
    call.argv.some((arg) => arg.endsWith('provino/dist/cli.js'))
  const calls: ExecRequest[] = []
  const seen: { runner: string; own: boolean; other: boolean }[] = []
  const parities: StatusParity[] = []
  const lines: string[] = []
  const run = corpusRun(host(dir))
  let outcome:
    | { results: readonly BenchResult[]; runners: Readonly<Record<string, string>> }
    | undefined
  let error: unknown
  try {
    outcome = await measureCorpusSuite(name, {
      run,
      dryRun: options.dryRun ?? false,
      repoRoot: dir,
      timeoutMs: 60_000,
      exec: async (call) => {
        calls.push(call)
        const provino = isProvino(call)
        const [own, other] = provino ? [provinoCache, jestCache] : [jestCache, provinoCache]
        seen.push({
          runner: provino ? 'provino' : 'jest',
          own: existsSync(own),
          other: existsSync(other),
        })
        // The run leaves its caches behind, as a runner does.
        await mkdir(own, { recursive: true })
        return { exitCode: 0, wallMs: provino ? 200 : 1000 }
      },
      onRun: () => {},
      onParity: (parity) => parities.push(parity),
      log: (line) => lines.push(line),
    })
  } catch (caught) {
    error = caught
  }
  return { run, calls, seen, parities, lines, outcome, error }
}

describe('a corpus suite measured', () => {
  test('holds one prepared tree for every timed run, interleaved, and releases it', async (t) => {
    let fake: ReturnType<typeof fakeCorpusHost> | undefined
    const { calls, outcome } = await measure(t, (dir) => {
      fake = fakeCorpusHost(dir)
      return fake
    })
    expect(fake?.events).toEqual([
      'probe',
      'candidate',
      'read swr',
      'hold swr',
      'projects swr',
      'release swr',
    ])
    // One warm-up each, then 10 warm and 5 cold rounds of Jest then Provino.
    expect(calls.length).toBe(32)
    const order = calls.map((call) =>
      call.argv.some((arg) => arg.includes('provino')) ? 'P' : 'J',
    )
    expect(order.join('')).toBe('JP'.repeat(16))
    expect(calls.every((call) => call.envOnly === true)).toBe(true)
    expect(outcome?.results.map((result) => `${result.subject.runner} ${result.cache}`)).toEqual([
      'jest warm',
      'jest cold',
      'provino:jest warm',
      'provino:jest cold',
    ])
    expect(outcome?.runners).toEqual({
      'provino-packed': '0.1.0-rc.9',
      'provino-packed-key': 'k1',
      'jest@swr': '30.2.0',
    })
  })

  test("a cold run deletes exactly its own runner's caches; a warm run keeps them", async (t) => {
    const { seen } = await measure(t, (dir) => fakeCorpusHost(dir))
    // Calls 0-1 are the warm-ups (nothing exists yet), 2-21 warm, 22-31 cold.
    expect(seen.slice(0, 2).map((entry) => entry.own)).toEqual([false, false])
    expect(seen.slice(2, 22).every((entry) => entry.own && entry.other)).toBe(true)
    expect(seen.slice(22).every((entry) => !entry.own && entry.other)).toBe(true)
  })

  test('the R6 read is the parity: a pass, a fail, and a read that throws fails closed while the runs still happen', async (t) => {
    const pass = await measure(t, (dir) => fakeCorpusHost(dir))
    expect(pass.parities.map((parity) => [parity.statusMatched, parity.referenceTests])).toEqual([
      [100, 100],
    ])
    expect(
      pass.lines.some((line) =>
        line.startsWith('R6 read (kept the candidate run of this build): read swr'),
      ),
    ).toBe(true)

    const low = await measure(t, (dir) =>
      fakeCorpusHost(dir, { read: async () => fakeReport(80, 100) }),
    )
    expect(low.parities[0]?.statusMatched).toBe(80)

    const missing = await measure(t, (dir) =>
      fakeCorpusHost(dir, {
        read: async () => {
          throw new HarnessError('HARNESS_CORPUS_GATE_INPUT', 'swr: reference run 1 is missing')
        },
      }),
    )
    expect(missing.parities[0]?.unavailable).toBe(
      'HARNESS_CORPUS_GATE_INPUT: swr: reference run 1 is missing',
    )
    expect(missing.calls.length).toBe(32)
  })

  test('a dry run packs no candidate, reads no parity, and times Jest in both places', async (t) => {
    let fake: ReturnType<typeof fakeCorpusHost> | undefined
    const { calls, parities, outcome } = await measure(
      t,
      (dir) => {
        fake = fakeCorpusHost(dir)
        return fake
      },
      { dryRun: true },
    )
    expect(fake?.events).toEqual(['probe', 'hold swr', 'projects swr', 'release swr'])
    expect(parities).toEqual([])
    expect(calls.length).toBe(32)
    expect(calls.every((call) => call.argv.some((arg) => arg.endsWith('jest/bin/jest.js')))).toBe(
      true,
    )
    expect(outcome?.results.map((result) => result.subject.runner)).toEqual([
      'jest',
      'jest',
      DRY_RUN_RUNNER,
      DRY_RUN_RUNNER,
    ])
  })

  test('a repository that is not installed, a probe that fails or a tree that cannot be held fails the suite, and a held tree is always released', async (t) => {
    const notInstalled = await measure(t, (dir) => fakeCorpusHost(dir, { installed: () => false }))
    expect(String(notInstalled.error)).toMatch(/swr is not installed .*corpus install swr/)
    expect(notInstalled.calls.length).toBe(0)

    const leak = await measure(t, (dir) =>
      fakeCorpusHost(dir, {
        probe: async () => {
          throw new HarnessError('HARNESS_CORPUS_SANDBOX_LEAK', 'tcp reached the network')
        },
      }),
    )
    expect(String(leak.error)).toMatch(/tcp reached the network/)
    expect(leak.calls.length).toBe(0)

    let fake: ReturnType<typeof fakeCorpusHost> | undefined
    const failing = await measure(t, (dir) => {
      fake = fakeCorpusHost(dir, {
        projects: () => {
          throw new HarnessError('HARNESS_CORPUS_RUN_FAILED', 'showConfig exited 1')
        },
      })
      return fake
    })
    expect(String(failing.error)).toMatch(/showConfig exited 1/)
    expect(fake?.events.at(-1)).toBe('release swr')
  })

  test('one probe and one candidate serve every suite of a command, a failure included', async (t) => {
    const dir = await scratch(t, 'corpus-once-')
    let probes = 0
    const run = corpusRun(
      fakeCorpusHost(dir, {
        probe: async () => {
          probes += 1
          throw new Error('denied')
        },
      }),
    )
    await expect(run.probe()).rejects.toThrow('denied')
    await expect(run.probe()).rejects.toThrow('denied')
    expect(probes).toBe(1)
    expect(await run.candidate()).toBe(await run.candidate())
  })
})
