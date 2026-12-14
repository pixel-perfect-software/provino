import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { HarnessError, type ParityDiff, type ParityReport } from '@provino/harness'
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
import { fakeCorpusHost, fakeReport, fakeTree, floorExec } from './internal/fake-corpus.ts'
import { scratch } from './internal/test-helpers.ts'
import { DRY_RUN_RUNNER } from './kill-check.ts'
import { parityLines, type StatusParity } from './parity.ts'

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
      repo: 'swr',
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
    // The record's command lines name no path of this machine.
    expect(jest?.subject.command).toBe(
      '(cd <corpus>/swr/runs/swr/tree && node <corpus>/swr/runs/swr/tree/node_modules/jest/bin/jest.js --ci)',
    )
    expect(provino?.subject.command).toBe(
      '(cd <corpus>/swr/runs/swr/tree && node <candidate>/node_modules/provino/dist/cli.js jest --ci)',
    )
    // Default workers: nothing the subject didn't pass.
    expect(subjects.some((entry) => entry.argv.some((arg) => /^(-w|--maxWorkers)/.test(arg)))).toBe(
      false,
    )
  })

  test("record a real path, a subdirectory, the cache beside the tree and Node's own arguments by the same stable labels", async (t) => {
    const { tree, projects } = await held(t, false)
    const real = '/private/var/folders/x/corpus/swr/runs/swr'
    const subjects = planCorpusSuite(
      {
        ...tree,
        cwd: `${real}/tree/packages/core`,
        jest: { ...tree.jest, bin: `${real}/cache/store/jest/bin/jest.js` },
        ...(tree.provino === undefined
          ? {}
          : {
              provino: {
                ...tree.provino,
                nodeArgs: ['--conditions=provino-source'],
                bin: '/Users/me/elsewhere/_provino/k1/node_modules/provino/src/cli.ts',
              },
            }),
      },
      projects,
      { configPath: undefined, dryRun: false, repo: 'swr' },
    )
    expect(subjects.map((entry) => entry.subject.command)).toEqual([
      '(cd <corpus>/swr/runs/swr/tree/packages/core && node <corpus>/swr/runs/swr/cache/store/jest/bin/jest.js --ci)',
      '(cd <corpus>/swr/runs/swr/tree/packages/core && node --conditions=provino-source <candidate>/node_modules/provino/src/cli.ts jest --ci)',
    ])
  })

  test('on a dry run are Jest twice, the second under the stand-in runner id at realm', async (t) => {
    const { tree, projects } = await held(t, true)
    const subjects = planCorpusSuite(tree, projects, {
      configPath: undefined,
      dryRun: true,
      repo: 'swr',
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
      planCorpusSuite(tree, projects, { configPath: undefined, dryRun: false, repo: 'swr' }),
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

  test('fails on any diff but passing assertions, as a synthetic read does, and never prints PASS above one', () => {
    const diff = (kind: ParityDiff['kind']): ParityReport => ({
      ...fakeReport(5, 5),
      diffs: [{ key: 'a.test.js > t#0', kind, cand: 'passed' }],
    })
    for (const kind of ['missing-in-reference', 'file-status', 'snapshot'] as const) {
      const parity = corpusStatusParity(diff(kind))
      expect(parity.ok).toBe(false)
      expect(parityLines(parity)[0]).toMatch(/^FAIL status parity/)
    }
    const assertions = corpusStatusParity(diff('passing-assertions'))
    expect(assertions.ok).toBe(true)
    expect(assertions.assertionDiffs.length).toBe(1)
  })

  test("says what it compared: the tests left out, the flaky ones among them, and the reference's total; over R2's cap it fails", () => {
    const report = fakeReport(98, 98, 100)
    const flaky = { ...report, counts: { ...report.counts, flaky: 1 } }
    const atCap = corpusStatusParity(flaky)
    expect(atCap.ok).toBe(true)
    expect(atCap.leftOut).toEqual({ tests: 2, flaky: 1, referenceTotal: 100, maxShare: 0.02 })
    expect(parityLines(atCap)[0]).toBe(
      'PASS status parity (provino): 98/98 compared tests have the same status (2 of 100 reference tests excluded, 1 of them flaky); 1/1 files; 0 candidate-only tests',
    )
    const over = corpusStatusParity(fakeReport(97, 97, 100))
    expect(over.ok).toBe(false)
    expect(parityLines(over).slice(0, 2)).toEqual([
      'FAIL status parity (provino): 97/97 compared tests have the same status (3 of 100 reference tests excluded, 0 of them flaky); 1/1 files; 0 candidate-only tests',
      "  excluded 3.0% of the reference's tests, over R2's cap of 2%",
    ])
  })
})

/** Measures one corpus suite on a fake corpus and a fake exec that makes each runner's caches as it runs. */
async function measure(
  t: Parameters<typeof scratch>[0],
  host: (dir: string) => CorpusHost,
  options: {
    readonly dryRun?: boolean
    readonly name?: string
    readonly timeoutMs?: number
    /** The exit of every floor run. Default 0. */
    readonly floorExit?: number
    /** Where the fake Provino writes its cache. Default: `<cwd>/node_modules/.cache/provino`. */
    readonly provinoCache?: (tree: { cwd: string; jestCache: string }) => string
  } = {},
) {
  const dir = await scratch(t, 'corpus-measure-')
  const name = options.name ?? 'swr'
  const { cwd, jestCache } = fakeTree(dir, name)
  const provinoCache =
    options.provinoCache?.({ cwd, jestCache }) ?? join(cwd, 'node_modules', '.cache', 'provino')
  const isProvino = (call: ExecRequest) =>
    call.argv.some((arg) => arg.endsWith('provino/dist/cli.js'))
  const calls: ExecRequest[] = []
  const floorCalls: ExecRequest[] = []
  const seen: { runner: string; own: boolean; other: boolean }[] = []
  const parities: StatusParity[] = []
  const lines: string[] = []
  const run = corpusRun(host(dir))
  let outcome: Awaited<ReturnType<typeof measureCorpusSuite>> | undefined
  let error: unknown
  try {
    outcome = await measureCorpusSuite(name, {
      run,
      dryRun: options.dryRun ?? false,
      timeoutMs: options.timeoutMs ?? 60_000,
      exec: async (call) => {
        // The floor pass runs after every timed run, and is not one of them.
        const floor = await floorExec(call, floorCalls, options.floorExit)
        if (floor !== undefined) return floor
        calls.push(call)
        call.onGroup?.(1000 + calls.length)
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
  return { run, calls, floorCalls, seen, parities, lines, outcome, error }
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
    // One warm-up each, then 10 warm and 5 cold rounds, Jest first on odd rounds and Provino first on even ones.
    expect(calls.length).toBe(32)
    const order = calls.map((call) =>
      call.argv.some((arg) => arg.includes('provino')) ? 'P' : 'J',
    )
    expect(order.join('')).toBe(`JP${'JPPJ'.repeat(7)}JP`)
    expect(calls.every((call) => call.envOnly === true)).toBe(true)
    expect(outcome?.results.map((result) => `${result.subject.runner} ${result.cache}`)).toEqual([
      'jest warm',
      'jest cold',
      'provino:jest warm',
      'provino:jest cold',
    ])
    // The packed candidate is the command's to record, once; a suite names only its own Jest. The
    // stored run its Provino runs could match is on Provino's results.
    expect(outcome?.runners).toEqual({ 'jest@swr': '30.2.0' })
    expect(outcome?.results.map((result) => result.expectedExit)).toEqual([
      undefined,
      undefined,
      { exitCode: 0, tests: { total: 100, failed: 0 } },
      { exitCode: 0, tests: { total: 100, failed: 0 } },
    ])
  })

  test('measures the floor in band after the timed runs and before the tree is released', async (t) => {
    let fake: ReturnType<typeof fakeCorpusHost> | undefined
    const { calls, floorCalls, outcome } = await measure(t, (dir) => {
      fake = fakeCorpusHost(dir)
      return fake
    })
    expect(calls.length).toBe(32)
    expect(floorCalls.length).toBe(2)
    expect(
      floorCalls.every((call) => call.argv.includes('--runInBand') && call.argv.includes('--json')),
    ).toBe(true)
    expect(fake?.events.at(-1)).toBe('release swr')
    expect(outcome?.floor).toMatchObject({
      benchId: 'swr',
      method: 'real-timers-and-children-in-band',
    })
    // The in-band run takes longer than the parallel timed ones: the timed run's timeout, once per
    // slot the reading divides by.
    const slots = availableParallelism()
    expect(outcome?.floor.slots).toBe(slots)
    expect(floorCalls.map((call) => call.timeoutMs)).toEqual([60_000 * slots, 60_000 * slots])
    expect(
      outcome?.floor.readings.map((reading) => [reading.runner, reading.ok, reading.floorMs]),
    ).toEqual([
      ['jest', true, 10],
      ['provino:jest', true, 12],
    ])
  })

  test('a floor pass that fails keeps every timed result and records the problem', async (t) => {
    const { outcome, error } = await measure(t, (dir) => fakeCorpusHost(dir), { floorExit: 1 })
    expect(error).toBeUndefined()
    expect(outcome?.results.length).toBe(4)
    expect(outcome?.floor.readings.map((reading) => [reading.ok, reading.problem])).toEqual([
      [false, 'the in-band run exited 1'],
      [false, 'not run: jest had no reading'],
    ])
  })

  test("writes every timed run's process group into the held tree's lock", async (t) => {
    let fake: ReturnType<typeof fakeCorpusHost> | undefined
    const { calls } = await measure(t, (dir) => {
      fake = fakeCorpusHost(dir)
      return fake
    })
    expect(calls.every((call) => call.onGroup !== undefined)).toBe(true)
    expect(fake?.groups.get('swr')).toEqual(calls.map((_, index) => 1001 + index))
  })

  test("gives a timed run the longer of the command's timeout and the subject's own", async (t) => {
    const longer = await measure(t, (dir) => fakeCorpusHost(dir, { timeoutMs: 90 * 60_000 }))
    expect(longer.calls.length).toBe(32)
    expect(longer.calls.every((call) => call.timeoutMs === 90 * 60_000)).toBe(true)
    const shorter = await measure(t, (dir) => fakeCorpusHost(dir, { timeoutMs: 30_000 }))
    expect(shorter.calls.length).toBe(32)
    expect(shorter.calls.every((call) => call.timeoutMs === 60_000)).toBe(true)
  })

  test("a cold run deletes exactly its own runner's caches; a warm run keeps them", async (t) => {
    const { seen } = await measure(t, (dir) => fakeCorpusHost(dir))
    // Calls 0-1 are the warm-ups (nothing exists yet), 2-21 warm, 22-31 cold.
    expect(seen.slice(0, 2).map((entry) => entry.own)).toEqual([false, false])
    expect(seen.slice(2, 22).every((entry) => entry.own && entry.other)).toBe(true)
    expect(seen.slice(22).every((entry) => !entry.own && entry.other)).toBe(true)
  })

  test("with an explicit cacheDirectory Provino's cache sits inside Jest's, and still no warm run follows a cold clear", async (t) => {
    const { seen } = await measure(
      t,
      (dir) =>
        fakeCorpusHost(dir, {
          projects: (name) => {
            const { cwd, jestCache } = fakeTree(dir, name)
            return [{ rootDir: cwd, cacheDirectory: jestCache }]
          },
        }),
      { provinoCache: ({ jestCache }) => join(jestCache, 'provino') },
    )
    expect(seen.length).toBe(32)
    // Every warm run (2-21) finds its own cache: Jest's cold clear, which also deletes Provino's
    // nested one, only comes after the last warm round.
    expect(seen.slice(2, 22).every((entry) => entry.own)).toBe(true)
    // Every cold run (22-31) starts without its own cache.
    expect(seen.slice(22).every((entry) => !entry.own)).toBe(true)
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
    const { calls, floorCalls, parities, outcome } = await measure(
      t,
      (dir) => {
        fake = fakeCorpusHost(dir)
        return fake
      },
      { dryRun: true },
    )
    // The floor pass measures the same two stand-ins, both Jest.
    expect(outcome?.floor.readings.map((reading) => reading.runner)).toEqual([
      'jest',
      DRY_RUN_RUNNER,
    ])
    expect(
      floorCalls.every((call) => call.argv.some((arg) => arg.endsWith('jest/bin/jest.js'))),
    ).toBe(true)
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
    expect(String(notInstalled.error)).toMatch(
      /swr: not installed at \w+ .*run "corpus fetch swr" and "corpus install swr" first/,
    )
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
