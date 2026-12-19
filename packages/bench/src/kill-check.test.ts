import assert from 'node:assert/strict'
import type {
  BenchFloor,
  BenchFloorReading,
  BenchLabel,
  BenchRecord,
  BenchResult,
  IsolationMode,
} from '@provino/types'
import { test } from 'provino'
import { parityOf, speedRow, testRecord } from './internal/test-helpers.ts'
import {
  evaluateKillCheck,
  formatKillCheck,
  ISOLATION_SUITE,
  KILL_CRITERION,
  type KillCheckSuite,
  type KillCheckVerdict,
  R6_SUITES,
} from './kill-check.ts'
import type { StatusParity } from './parity.ts'
import { wallStats } from './stats.ts'

const APP: readonly KillCheckSuite[] = [{ name: 'app-500' }]

// R6's list with the five corpus suites pending, as a run that can reach only the synthetic ones
// would list them: how the gate treats a pending suite is held here.
const WITH_PENDING: readonly KillCheckSuite[] = R6_SUITES.map((suite) =>
  suite.source === 'corpus' ? { ...suite, pending: 'corpus repo: not installed here' } : suite,
)

type Wall = number | readonly number[]

interface Walls {
  readonly jest?: Wall
  /** The tier the speed check reads; it takes `registry`'s wall unless given. */
  readonly realm?: Wall
  readonly registry?: Wall
  readonly none?: Wall
}

function samples(value: Wall, cache: 'warm' | 'cold'): number[] {
  if (typeof value !== 'number') return [...value]
  return Array.from({ length: cache === 'warm' ? 10 : 5 }, () => value)
}

function result(
  bench: string,
  runner: string,
  isolation: IsolationMode,
  cache: 'warm' | 'cold',
  wall: Wall,
): BenchResult {
  return {
    benchId: bench,
    subject: { runner, version: '1.0.0', isolation, command: `run ${runner}` },
    cache,
    wall: wallStats(samples(wall, cache)),
    ok: true,
  }
}

// One suite's results for both cache states. Identical samples make a CI equal its ratio.
function suiteResults(
  bench: string,
  warm: Walls,
  cold: Walls = warm,
  runner = 'provino:jest',
): BenchResult[] {
  const out: BenchResult[] = []
  for (const [cache, walls] of [
    ['warm', warm],
    ['cold', cold],
  ] as const) {
    if (walls.jest !== undefined) {
      out.push(result(bench, 'jest', 'runner-default', cache, walls.jest))
    }
    const realm = walls.realm ?? walls.registry
    if (realm !== undefined) out.push(result(bench, runner, 'realm', cache, realm))
    if (walls.registry !== undefined) {
      out.push(result(bench, runner, 'registry', cache, walls.registry))
    }
    if (walls.none !== undefined) out.push(result(bench, runner, 'none', cache, walls.none))
  }
  return out
}

function recordOf(results: BenchResult[], label: BenchLabel = 'local'): BenchRecord {
  return testRecord(results, label)
}

const GOOD_PARITY = new Map([['app-500', parityOf(4000, 4000)]])

function verdictOf(
  results: BenchResult[],
  options: {
    readonly suites?: readonly KillCheckSuite[]
    readonly parity?: ReadonlyMap<string, StatusParity>
    readonly dryRun?: boolean
    readonly label?: BenchLabel
  } = {},
) {
  return evaluateKillCheck({
    record: recordOf(results, options.label),
    suites: options.suites ?? APP,
    parity: options.parity ?? GOOD_PARITY,
    dryRun: options.dryRun ?? false,
  })
}

// The suites the gate measured, narrowed from the verdict's union.
function measuredOf(verdict: KillCheckVerdict) {
  return verdict.suites.flatMap((suite) => ('pending' in suite ? [] : [suite]))
}

const passing = (): BenchResult[] =>
  suiteResults(
    'app-500',
    { jest: 100, registry: 30, none: 20 },
    { jest: 100, registry: 40, none: 30 },
  )

// The two synthetic suites, both passing: mock-heavy-500 is measured at `registry` only.
const passingSynthetic = (): BenchResult[] => [
  ...passing(),
  ...suiteResults('mock-heavy-500', { jest: 100, registry: 35 }, { jest: 100, registry: 45 }),
]
const SYNTHETIC_PARITY = new Map([
  ['app-500', parityOf(4000, 4000)],
  ['mock-heavy-500', parityOf(2000, 2000)],
])

// Isolation kept comfortably passing so a test can vary only the speed.
const FINE_COLD: Walls = { jest: 100, registry: 10, none: 10 }

test('the criterion is no slower than Jest, with the old bars as targets, and R2, as fixed numbers', () => {
  assert.deepEqual(KILL_CRITERION, {
    warmMaxRatio: 1,
    warmTargetRatio: 0.5,
    coldTargetRatio: 0.8,
    isolationMaxRatio: 3,
    minStatusParity: 0.9,
  })
  assert.equal(ISOLATION_SUITE, 'app-500')
  assert.deepEqual(
    R6_SUITES.map((suite) => suite.name),
    [
      'app-500',
      'mock-heavy-500',
      'jest-extended',
      'react-hook-form',
      'mobx',
      'swr',
      'styled-components',
    ],
  )
  assert.ok(
    R6_SUITES.every((suite) => suite.pending === undefined),
    'every suite is measured',
  )
  assert.deepEqual(
    R6_SUITES.filter((suite) => suite.source === 'corpus').map((suite) => suite.name),
    ['jest-extended', 'react-hook-form', 'mobx', 'swr', 'styled-components'],
  )
})

test('the synthetic suites alone are NO-GO now that the five corpus suites are measured: no result never passes', () => {
  const verdict = verdictOf(passingSynthetic(), { suites: R6_SUITES, parity: SYNTHETIC_PARITY })
  assert.equal(verdict.outcome, 'NO-GO')
  assert.equal(measuredOf(verdict).length, 7)
  const failures = verdict.failures.join('\n')
  for (const name of ['jest-extended', 'react-hook-form', 'mobx', 'swr', 'styled-components']) {
    assert.match(failures, new RegExp(`${name} warm: no Provino realm result`))
    assert.match(failures, new RegExp(`${name} parity: no parity was read`))
  }
})

test('passing synthetic suites are GO, provisional while five suites are pending', () => {
  const verdict = verdictOf(passingSynthetic(), { suites: WITH_PENDING, parity: SYNTHETIC_PARITY })
  assert.equal(verdict.outcome, 'GO')
  assert.deepEqual(verdict.failures, [])
  assert.equal(verdict.provisional, true)
  assert.equal(measuredOf(verdict).length, 2)
  assert.equal(verdict.suites.length - measuredOf(verdict).length, 5)
})

test('a measured mock-heavy-500 with no result, or no parity, is NO-GO: no data never passes', () => {
  const missing = verdictOf(passing(), { suites: R6_SUITES, parity: SYNTHETIC_PARITY })
  assert.equal(missing.outcome, 'NO-GO')
  assert.match(missing.failures.join('\n'), /mock-heavy-500 warm: no Provino realm result/)
  assert.match(missing.failures.join('\n'), /mock-heavy-500 cold: no Provino realm result/)
  const unread = verdictOf(passingSynthetic(), { suites: R6_SUITES })
  assert.equal(unread.outcome, 'NO-GO')
  assert.match(unread.failures.join('\n'), /mock-heavy-500 parity: no parity was read/)
})

test('warm: exactly 1.00 passes, a hair over fails', () => {
  const only = (registry: number) =>
    suiteResults('app-500', { jest: 100, registry, none: 100 }, FINE_COLD)
  const at = verdictOf(only(100))
  assert.equal(measuredOf(at)[0]?.warm.ok, true)
  assert.equal(at.outcome, 'GO')
  const over = verdictOf(only(100.1))
  assert.equal(measuredOf(over)[0]?.warm.ok, false)
  assert.equal(over.outcome, 'NO-GO')
  assert.match(over.failures.join('\n'), /app-500 warm: .*upper bound 1\.001 is above 1\.00/)
})

test('a warm upper bound of 1.02 is NO-GO although the cold run is far under', () => {
  const verdict = verdictOf(
    suiteResults(
      'app-500',
      { jest: 100, registry: 102, none: 102 },
      { jest: 100, registry: 30, none: 30 },
    ),
  )
  assert.equal(verdict.outcome, 'NO-GO')
  assert.equal(verdict.speedFailedSuites, 1)
  assert.match(verdict.failures.join('\n'), /app-500 warm: .*upper bound 1\.020 is above 1\.00/)
})

test('a suite at warm 0.90 and cold 1.30 is GO and prints cold as reported', () => {
  const verdict = verdictOf(
    suiteResults(
      'app-500',
      { jest: 100, registry: 90, none: 90 },
      { jest: 100, registry: 130, none: 130 },
    ),
  )
  assert.equal(verdict.outcome, 'GO')
  assert.deepEqual(verdict.failures, [])
  assert.equal(verdict.speedFailedSuites, 0)
  const cold = measuredOf(verdict)[0]?.cold
  assert.equal(cold?.gated, false)
  assert.equal(cold?.ratio?.ratio, 1.3)
  const text = formatKillCheck(verdict).join('\n')
  assert.match(text, /1\.300 \(1\.300-1\.300\) +reported +0\.80: not met/)
  assert.doesNotMatch(text, /NO-GO|miss the speed gate/)
})

test('a cold run that failed is NO-GO, though a cold ratio is never gated', () => {
  const results = suiteResults('app-500', { jest: 100, registry: 90, none: 90 }).map((entry) =>
    entry.cache === 'cold' && entry.subject.isolation === 'realm' ? { ...entry, ok: false } : entry,
  )
  const verdict = verdictOf(results)
  assert.equal(verdict.outcome, 'NO-GO')
  assert.equal(measuredOf(verdict)[0]?.cold.ratio, undefined)
  assert.match(verdict.failures.join('\n'), /app-500 cold: .*failing run, so there is no ratio/)
  assert.equal(verdict.speedFailedSuites, 0)
})

test('the count line counts warm misses only', () => {
  const verdict = verdictOf(
    suiteResults(
      'app-500',
      { jest: 100, registry: 90, none: 90 },
      { jest: 100, registry: 150, none: 150 },
    ),
  )
  assert.equal(verdict.speedFailedSuites, 0)
  assert.doesNotMatch(formatKillCheck(verdict).join('\n'), /miss the speed gate/)
  const warmMiss = verdictOf(
    suiteResults(
      'app-500',
      { jest: 100, registry: 110, none: 110 },
      { jest: 100, registry: 150, none: 150 },
    ),
  )
  assert.equal(warmMiss.speedFailedSuites, 1)
  assert.match(
    formatKillCheck(warmMiss).join('\n'),
    /1 of 1 measured suites miss the speed gate \(no slower than Jest on warm runs\)/,
  )
})

test('a suite over the old targets and under 1.00 is GO and prints that the target is not met', () => {
  const verdict = verdictOf(
    suiteResults(
      'app-500',
      { jest: 100, registry: 90, none: 90 },
      { jest: 100, registry: 95, none: 95 },
    ),
  )
  assert.equal(verdict.outcome, 'GO')
  assert.deepEqual(verdict.failures, [])
  const suite = measuredOf(verdict)[0]
  assert.equal(suite?.warm.targetMet, false)
  assert.equal(suite?.cold.targetMet, false)
  assert.equal(verdict.speedFailedSuites, 0)
  const text = formatKillCheck(verdict).join('\n')
  assert.match(text, /<=1\.00 pass +0\.50: not met/)
  assert.match(text, /reported +0\.80: not met/)
  assert.doesNotMatch(text, /NO-GO/)
})

test('a median ratio under the limit with an upper bound over it is NO-GO', () => {
  const noisy = [60, 60, 60, 60, 90, 90, 90, 120, 120, 120]
  const verdict = verdictOf(
    suiteResults('app-500', { jest: 100, registry: noisy, none: 90 }, FINE_COLD),
  )
  const warm = measuredOf(verdict)[0]?.warm
  assert.ok(warm?.ratio)
  assert.ok(warm.ratio.ratio <= 1, `median ratio ${warm.ratio.ratio}`)
  assert.ok(warm.ratio.high > 1, `upper bound ${warm.ratio.high}`)
  assert.equal(warm.ok, false)
  assert.equal(verdict.outcome, 'NO-GO')
})

test('a failing run or a missing result fails with no ratio', () => {
  const failed = passing().map((entry) =>
    entry.cache === 'warm' && entry.subject.isolation === 'realm' ? { ...entry, ok: false } : entry,
  )
  const failedVerdict = verdictOf(failed)
  assert.equal(measuredOf(failedVerdict)[0]?.warm.ok, false)
  assert.equal(measuredOf(failedVerdict)[0]?.warm.ratio, undefined)
  assert.match(
    failedVerdict.failures.join('\n'),
    /app-500 warm: the Provino realm result has a failing run/,
  )
  assert.equal(failedVerdict.outcome, 'NO-GO')

  const noJest = verdictOf(passing().filter((entry) => entry.subject.runner !== 'jest'))
  assert.equal(measuredOf(noJest)[0]?.cold.ratio, undefined)
  assert.match(noJest.failures.join('\n'), /app-500 cold: no Jest result/)
  assert.equal(noJest.outcome, 'NO-GO')

  const nothing = verdictOf([])
  assert.equal(nothing.outcome, 'NO-GO')
  assert.ok(nothing.isolation.every((check) => !check.ok && check.ratio === undefined))
})

test('isolation: 3.0 passes, over fails, on the point ratio', () => {
  const at = verdictOf(suiteResults('app-500', { jest: 1000, registry: 300, none: 100 }))
  assert.ok(at.isolation.every((check) => check.ok))
  assert.equal(at.outcome, 'GO')
  const over = verdictOf(
    suiteResults(
      'app-500',
      { jest: 1000, registry: 301, none: 100 },
      { jest: 1000, registry: 300, none: 100 },
    ),
  )
  assert.deepEqual(
    over.isolation.map((check) => check.ok),
    [false, true],
  )
  assert.equal(over.outcome, 'NO-GO')
  assert.ok(over.isolation[0]?.ratio, 'the CI is reported beside the point ratio')
})

test('isolation needs warm and cold: warm passing with cold failing is NO-GO', () => {
  const verdict = verdictOf(
    suiteResults(
      'app-500',
      { jest: 1000, registry: 200, none: 100 },
      { jest: 1000, registry: 400, none: 100 },
    ),
  )
  assert.deepEqual(
    verdict.isolation.map((check) => [check.cache, check.ok]),
    [
      ['warm', true],
      ['cold', false],
    ],
  )
  assert.equal(verdict.outcome, 'NO-GO')
  assert.match(
    verdict.failures.join('\n'),
    /isolation app-500 cold: registry\/none median ratio 4\.000 is above 3\.0/,
  )
})

test('a failed none run or a missing none result fails isolation', () => {
  const failed = passing().map((entry) =>
    entry.subject.isolation === 'none' && entry.cache === 'cold' ? { ...entry, ok: false } : entry,
  )
  assert.equal(verdictOf(failed).outcome, 'NO-GO')
  const verdict = verdictOf(passing().filter((entry) => entry.subject.isolation !== 'none'))
  assert.equal(verdict.outcome, 'NO-GO')
  assert.match(verdict.failures.join('\n'), /no Provino none result/)
})

test('parity: 9/10 passes, 899/1000 fails, and anything unreadable fails', () => {
  const run = (read: StatusParity | undefined) =>
    verdictOf(passing(), { parity: new Map(read === undefined ? [] : [['app-500', read]]) })
  assert.equal(run(parityOf(9, 10)).outcome, 'GO')
  const low = run(parityOf(899, 1000))
  assert.equal(low.outcome, 'NO-GO')
  assert.match(low.failures.join('\n'), /app-500 parity: 899\/1000 .*89\.9%.* below 90%/)
  assert.equal(run(parityOf(0, 10, { unavailable: 'HARNESS_X: no' })).outcome, 'NO-GO')
  assert.equal(run(parityOf(10, 10, { unavailable: 'set' })).outcome, 'NO-GO')
  assert.equal(run(parityOf(0, 0)).outcome, 'NO-GO')
  assert.equal(run(undefined).outcome, 'NO-GO')
  assert.match(run(undefined).failures.join('\n'), /no parity was read/)
})

test('a dry run skips parity and never fails on it', () => {
  const verdict = verdictOf(passing(), { parity: new Map(), dryRun: true })
  assert.equal(measuredOf(verdict)[0]?.parity.status, 'skipped')
  assert.deepEqual(
    verdict.failures,
    ['dry run: Jest stood in for Provino, so the outcome is never GO'],
    'parity adds no failure',
  )
  assert.equal(verdict.provisional, true)
})

test('pending suites are listed and never measured', () => {
  const verdict = verdictOf(passingSynthetic(), { suites: WITH_PENDING, parity: SYNTHETIC_PARITY })
  const pending = verdict.suites.filter((suite) => 'pending' in suite)
  assert.equal(pending.length, 5)
  for (const suite of pending) {
    assert.equal('warm' in suite, false)
    assert.equal('cold' in suite, false)
    assert.equal('parity' in suite, false)
  }
})

test('provisional unless pinned, complete and not a dry run', () => {
  const all: KillCheckSuite[] = R6_SUITES.map((suite) => ({ name: suite.name }))
  const everything = (): BenchResult[] =>
    all.flatMap((suite) => {
      const none = suite.name === ISOLATION_SUITE ? { none: 20 } : {}
      return suiteResults(
        suite.name,
        { jest: 100, registry: 30, ...none },
        { jest: 100, registry: 40, ...none },
      )
    })
  const parity = new Map(all.map((suite) => [suite.name, parityOf(10, 10)]))
  for (const label of ['local', 'desktop'] as const) {
    assert.equal(verdictOf(passing(), { label, suites: R6_SUITES }).provisional, true, label)
    assert.equal(verdictOf(everything(), { label, suites: all, parity }).provisional, true, label)
  }
  assert.equal(verdictOf(passing(), { label: 'pinned', suites: WITH_PENDING }).provisional, true)
  assert.equal(
    verdictOf(everything(), { label: 'pinned', suites: all, parity, dryRun: true }).provisional,
    true,
  )
  const final = verdictOf(everything(), { label: 'pinned', suites: all, parity })
  assert.equal(final.outcome, 'GO')
  assert.equal(final.provisional, false)
  assert.ok(formatKillCheck(final).includes('[pinned] VERDICT: GO'))
})

test('a speed miss on suites is counted and printed, with no redesign instruction', () => {
  const both: KillCheckSuite[] = [{ name: 'app-500' }, { name: 'other' }]
  const parity = new Map([
    ['app-500', parityOf(10, 10)],
    ['other', parityOf(10, 10)],
  ])
  const slow = (bench: string) => suiteResults(bench, { jest: 100, registry: 120 })
  const fast = (bench: string) => suiteResults(bench, { jest: 100, registry: 30 })
  // registry/none on app-500 stays under 3.0 either way
  const none = suiteResults('app-500', { none: 120 })
  const one = verdictOf([...slow('app-500'), ...fast('other'), ...none], { suites: both, parity })
  assert.equal(one.speedFailedSuites, 1)
  assert.match(
    formatKillCheck(one).join('\n'),
    /1 of 2 measured suites miss the speed gate \(no slower than Jest on warm runs\)/,
  )
  const two = verdictOf([...slow('app-500'), ...slow('other'), ...none], { suites: both, parity })
  assert.equal(two.speedFailedSuites, 2)
  const text = formatKillCheck(two).join('\n')
  assert.match(text, /2 of 2 measured suites miss the speed gate/)
  assert.doesNotMatch(text, /redesign|Phase 1/)
  assert.doesNotMatch(formatKillCheck(verdictOf(passing())).join('\n'), /miss the speed gate/)
})

const EVERY: KillCheckSuite[] = R6_SUITES.map((suite) => ({ name: suite.name }))
const everyParity = new Map(EVERY.map((suite) => [suite.name, parityOf(10, 10)]))
const everyResults = (): BenchResult[] =>
  EVERY.flatMap((suite) => {
    const none = suite.name === ISOLATION_SUITE ? { none: 20 } : {}
    return suiteResults(
      suite.name,
      { jest: 100, registry: 30, ...none },
      { jest: 100, registry: 40, ...none },
    )
  })

test('provisional is judged against the seven R6 suites, not the caller list', () => {
  const pinned = (
    results: BenchResult[],
    suites: readonly KillCheckSuite[],
    parity = GOOD_PARITY,
  ) => verdictOf(results, { label: 'pinned', suites, parity })
  const subset = pinned(passing(), [{ name: 'app-500' }])
  assert.equal(subset.outcome, 'GO')
  assert.equal(subset.provisional, true)
  assert.doesNotMatch(formatKillCheck(subset).join('\n'), /all 1 suites measured/)

  const empty = pinned([], [])
  assert.equal(empty.outcome, 'NO-GO')
  assert.equal(measuredOf(empty).length, 0)
  assert.match(empty.failures.join('\n'), /no suite was measured/)

  const pending = pinned(
    passing(),
    R6_SUITES.map((suite) => ({ name: suite.name, pending: 'later' })),
  )
  assert.equal(pending.outcome, 'NO-GO')
  assert.match(pending.failures.join('\n'), /no suite was measured/)

  const final = pinned(everyResults(), EVERY, everyParity)
  assert.equal(final.outcome, 'GO')
  assert.equal(final.provisional, false)

  // The real list: all seven measured and pinned decides, and a corpus suite with no result is a
  // NO-GO, never a pass.
  const real = pinned(everyResults(), R6_SUITES, everyParity)
  assert.equal(real.outcome, 'GO')
  assert.equal(real.provisional, false)
  assert.match(formatKillCheck(real).join('\n'), /\[pinned\] VERDICT: GO$/m)
  const lost = pinned(
    everyResults().filter((entry) => entry.benchId !== 'swr'),
    R6_SUITES,
    everyParity,
  )
  assert.equal(lost.outcome, 'NO-GO')
  assert.match(lost.failures.join('\n'), /swr warm: no Provino realm result/)
})

test('the speed check reads the realm tier: a realm leg over the warm limit is NO-GO although registry passes', () => {
  const verdict = verdictOf(
    suiteResults(
      'app-500',
      { jest: 100, realm: 120, registry: 30, none: 20 },
      { jest: 100, realm: 40, registry: 40, none: 30 },
    ),
  )
  assert.equal(verdict.outcome, 'NO-GO')
  assert.match(
    verdict.failures.join('\n'),
    /app-500 warm: the 95% CI's upper bound 1\.2.* is above 1\.00/,
  )
  assert.equal(measuredOf(verdict)[0]?.cold.ok, true)
})

test('a passing realm leg is a GO, and a record with no realm leg is NO-GO whatever registry did', () => {
  const walls = (): BenchResult[] =>
    suiteResults(
      'app-500',
      { jest: 100, realm: 45, registry: 30, none: 20 },
      { jest: 100, realm: 70, registry: 40, none: 30 },
    )
  assert.equal(verdictOf(walls()).outcome, 'GO')
  const noRealm = verdictOf(walls().filter((entry) => entry.subject.isolation !== 'realm'))
  assert.equal(noRealm.outcome, 'NO-GO')
  assert.match(noRealm.failures.join('\n'), /app-500 warm: no Provino realm result/)
})

test('the isolation check keeps reading registry over none, whatever realm did', () => {
  const verdict = verdictOf(
    suiteResults('app-500', { jest: 1000, realm: 100, registry: 400, none: 100 }, FINE_COLD),
  )
  assert.equal(verdict.outcome, 'NO-GO')
  assert.match(
    verdict.failures.join('\n'),
    /isolation app-500 warm: registry\/none median ratio 4\.000/,
  )
})

test('only a real speed miss is counted, never a missing result or a failing run', () => {
  const both: KillCheckSuite[] = [{ name: 'app-500' }, { name: 'other' }]
  const parity = new Map([
    ['app-500', parityOf(10, 10)],
    ['other', parityOf(10, 10)],
  ])
  const failing = (bench: string) =>
    suiteResults(bench, { jest: 100, registry: 30 }).map((entry) => ({ ...entry, ok: false }))
  const none = suiteResults('app-500', { none: 20 })
  const broken = verdictOf([...failing('app-500'), ...failing('other'), ...none], {
    suites: both,
    parity,
  })
  assert.equal(broken.outcome, 'NO-GO')
  assert.equal(broken.speedFailedSuites, 0)
  assert.doesNotMatch(formatKillCheck(broken).join('\n'), /miss the speed gate/)
  const missing = verdictOf(none, { suites: both, parity })
  assert.equal(missing.outcome, 'NO-GO')
  assert.equal(missing.speedFailedSuites, 0)
})

test('failure text never rounds a miss onto the limit', () => {
  // 3599/4000 is 89.975%, which toFixed(1) prints as 90.0%
  const low = verdictOf(passing(), { parity: new Map([['app-500', parityOf(3599, 4000)]]) })
  assert.equal(low.outcome, 'NO-GO')
  const lowText = [...low.failures, ...formatKillCheck(low)].join('\n')
  assert.doesNotMatch(lowText, /\b90\.0%/)
  assert.match(lowText, /\(89\.98%\), below 90%/)
  assert.match(lowText, /89\.98% \(3599\/4000\) FAIL/)

  // 1.000004 prints as 1.000, over the 1.00 limit
  const warm = verdictOf(
    suiteResults('app-500', { jest: 1000000, registry: 1000004, none: 1000004 }, FINE_COLD),
  )
  assert.equal(warm.outcome, 'NO-GO')
  const warmText = [...warm.failures, ...formatKillCheck(warm)].join('\n')
  assert.match(warmText, /upper bound 1\.000004 is above 1\.00/)
  assert.match(warmText, /1\.000 \(1\.000-1\.000004\) +<=1\.00 FAIL/)

  // 3.0004 prints as 3.000, over the 3.0 limit
  const iso = verdictOf(suiteResults('app-500', { jest: 1000000, registry: 300040, none: 100000 }))
  assert.equal(iso.outcome, 'NO-GO')
  const isoText = [...iso.failures, ...formatKillCheck(iso)].join('\n')
  assert.match(isoText, /registry\/none median ratio 3\.0004 is above 3\.0/)
  assert.match(isoText, /registry\/none warm: median ratio 3\.0004 \(.*\), <=3\.0 FAIL/)
  // a passing value keeps its three decimals
  assert.match(formatKillCheck(verdictOf(passing())).join('\n'), /median ratio 1\.500 \(95% CI/)
})

test('isolation is held to the point ratio, not the CI upper bound', () => {
  const noisy = [100, 100, 100, 100, 290, 290, 290, 500, 500, 500]
  const warm: Walls = { jest: 1000, registry: noisy, none: 100 }
  const verdict = verdictOf(suiteResults('app-500', warm, { jest: 1000, registry: 200, none: 100 }))
  const check = verdict.isolation[0]
  assert.ok(check?.ratio)
  assert.ok(check.ratio.ratio <= 3, `point ratio ${check.ratio.ratio}`)
  assert.ok(check.ratio.high > 3, `upper bound ${check.ratio.high}`)
  assert.equal(check.ok, true)
  assert.equal(verdict.outcome, 'GO')
})

test('each ratio is matched on suite and cache: Jest differs by both', () => {
  const both: KillCheckSuite[] = [{ name: 'app-500' }, { name: 'other' }]
  const parity = new Map([
    ['app-500', parityOf(10, 10)],
    ['other', parityOf(10, 10)],
  ])
  const verdict = verdictOf(
    [
      ...suiteResults(
        'app-500',
        { jest: 100, registry: 40, none: 20 },
        { jest: 400, registry: 200, none: 100 },
      ),
      ...suiteResults('other', { jest: 1000, registry: 300 }, { jest: 200, registry: 100 }),
    ],
    { suites: both, parity },
  )
  assert.equal(verdict.outcome, 'GO')
  const ratios = measuredOf(verdict).map((suite) => [
    suite.warm.ratio?.ratio,
    suite.cold.ratio?.ratio,
  ])
  assert.deepEqual(ratios, [
    [0.4, 0.5],
    [0.3, 0.5],
  ])
})

test('a ratio of exactly 1.0 is GO and one over it is NO-GO', () => {
  const at = verdictOf(suiteResults('app-500', { jest: 100, registry: 100, none: 100 }))
  assert.equal(at.outcome, 'GO')
  assert.equal(measuredOf(at)[0]?.warm.ratio?.ratio, 1)
  const over = verdictOf(suiteResults('app-500', { jest: 100, registry: 101, none: 100 }))
  assert.equal(over.outcome, 'NO-GO')
})

test('a dry run is never GO, even at exactly 1.00 where every check passes', () => {
  const standIn = suiteResults(
    'app-500',
    { jest: 100, registry: 100, none: 100 },
    undefined,
    'jest-as-provino',
  )
  const verdict = verdictOf(standIn, { dryRun: true })
  assert.ok(
    verdict.isolation.every((check) => check.ok) &&
      measuredOf(verdict).every((suite) => suite.warm.ok && suite.cold.ok),
    'every check held',
  )
  assert.equal(verdict.outcome, 'NO-GO')
  assert.equal(verdict.failures.length, 1)
  assert.equal(verdict.dryRun, true)
})

test('the report has the literal strings, three decimals, and the label on every line', () => {
  const lines = formatKillCheck(
    verdictOf(passingSynthetic(), { suites: WITH_PENDING, parity: SYNTHETIC_PARITY }),
  )
  assert.ok(lines.length > 8)
  assert.ok(
    lines.every((line) => line.startsWith('[local] ')),
    lines.join('\n'),
  )
  const text = lines.join('\n')
  assert.match(
    text,
    /\[local\] suite +parity \(>=90%\) +warm ratio \(95% CI\) +warm bar +warm target +cold ratio \(95% CI\) +cold bar +cold target/,
  )
  assert.match(text, speedRow('app-500', '100.0% (4000/4000)', '0.300', '0.400'))
  assert.match(text, speedRow('mock-heavy-500', '100.0% (2000/2000)', '0.350', '0.450'))
  assert.match(text, /jest-extended +PENDING: corpus repo/)
  assert.equal(text.match(/ {2}PENDING:/g)?.length, 5)
  assert.match(
    text,
    /isolation app-500 registry\/none warm: median ratio 1\.500 \(95% CI 1\.500-1\.500\), <=3\.0 pass/,
  )
  assert.match(text, /isolation app-500 registry\/none cold: median ratio 1\.333/)
  assert.match(text, /\[local\] VERDICT: GO, PROVISIONAL \(local\)$/m)
  assert.match(
    text,
    /2 of 7 suites measured, 5 PENDING: the verdict is provisional\. A release GO is decided outside this tool, from two full 7-suite kill-checks on a quiet machine on different days with the same verdict\./,
  )

  const slow = suiteResults('app-500', { jest: 100, registry: 101, none: 100 })
  const bad = formatKillCheck(verdictOf(slow))
  assert.ok(bad.every((line) => line.startsWith('[local] ')))
  assert.match(bad.join('\n'), /\[local\] NO-GO: app-500 warm/)
  assert.ok(bad.includes('[local] VERDICT: NO-GO, PROVISIONAL (local)'))

  const parityText = (read: StatusParity): string =>
    formatKillCheck(verdictOf(passing(), { parity: new Map([['app-500', read]]) })).join('\n')
  assert.match(parityText(parityOf(899, 1000)), /app-500 +89\.9% \(899\/1000\) FAIL +0\.300/)
  assert.match(parityText(parityOf(0, 0)), /app-500 +no data FAIL +0\.300/)

  const dry = formatKillCheck(
    verdictOf(
      suiteResults(
        'app-500',
        { jest: 100, registry: 100, none: 100 },
        undefined,
        'jest-as-provino',
      ),
      { dryRun: true },
    ),
  )
  assert.ok(dry.includes('[local] VERDICT: NO-GO, PROVISIONAL (local), DRY RUN'))
  assert.match(
    dry.join('\n'),
    /DRY RUN: Jest stood in for Provino \(runner jest-as-provino\).*Parity was not read\./,
  )

  const desktop = formatKillCheck(verdictOf(passing(), { label: 'desktop' }))
  assert.ok(desktop.includes('[desktop] VERDICT: GO, PROVISIONAL (desktop)'))
})

// The floor (the wait no runner can shorten): printed for the corpus suites as information, never a bar.
const CORPUS: readonly KillCheckSuite[] = [{ name: 'timer-bound', source: 'corpus' }]
const TIMER_PARITY = new Map([['timer-bound', parityOf(100, 100)]])

function reading(
  runner: string,
  floorMs: number,
  extra: Partial<BenchFloorReading> = {},
): BenchFloorReading {
  return {
    runner,
    version: '1.0.0',
    isolation: 'runner-default',
    ok: true,
    files: 3,
    floorMs,
    criticalPathMs: floorMs,
    criticalPathFile: 'src/slow.test.ts',
    workMs: floorMs * 3,
    timersMs: floorMs * 2,
    childrenMs: floorMs,
    droppedEvents: 0,
    ...extra,
  }
}

function floorOf(readings: readonly BenchFloorReading[], benchId = 'timer-bound'): BenchFloor {
  return { benchId, method: 'real-timers-and-children-in-band', slots: 12, readings }
}

function withFloors(results: BenchResult[], floors: readonly BenchFloor[]): BenchRecord {
  return { ...recordOf(results), floors }
}

function floorVerdict(
  results: BenchResult[],
  floors: readonly BenchFloor[] | undefined,
  suites: readonly KillCheckSuite[] = CORPUS,
  parity: ReadonlyMap<string, StatusParity> = TIMER_PARITY,
): KillCheckVerdict {
  const record = floors === undefined ? recordOf(results) : withFloors(results, floors)
  return evaluateKillCheck({ record, suites, parity, dryRun: false })
}

// Jest 7700 ms, Provino 7500 ms, on every cache state.
const timerResults = (jest = 7700, provino = 7500): BenchResult[] =>
  suiteResults('timer-bound', { jest, realm: provino }, { jest, realm: provino })

const TIMER_FLOOR = floorOf([reading('jest', 7000), reading('provino:jest', 7090)])

const firstOf = (verdict: KillCheckVerdict) => {
  const suite = measuredOf(verdict)[0]
  assert.ok(suite)
  return suite
}

type FloorCase = {
  readonly name: string
  readonly results: BenchResult[]
  readonly floors: readonly BenchFloor[] | undefined
  /** What the suite's floor line says (it is matched on the whole report). */
  readonly line: RegExp
}

const FLOOR_PROBLEM: readonly [string, readonly BenchFloor[]][] = [
  [
    'one reading is not ok',
    [floorOf([reading('jest', 7000), reading('p', 7000, { ok: false, problem: 'timed out' })])],
  ],
  ['only one runner', [floorOf([reading('jest', 7000)])]],
  ['both readings from one runner', [floorOf([reading('jest', 7000), reading('jest', 7000)])]],
  ['a duplicate entry', [TIMER_FLOOR, TIMER_FLOOR]],
  ['a NaN floor', [floorOf([reading('jest', Number.NaN), reading('p', 7000)])]],
  ['a negative floor', [floorOf([reading('jest', 7000), reading('p', -1)])]],
  ['another suite only', [floorOf([reading('jest', 7000), reading('p', 7000)], 'other')]],
]

const FLOOR_CASES: readonly FloorCase[] = [
  {
    name: 'no floors recorded',
    results: timerResults(),
    floors: undefined,
    line: /timer-bound floor: not measured \(no floor was recorded\)/,
  },
  {
    name: 'a usable floor',
    results: timerResults(),
    floors: [TIMER_FLOOR],
    line: /\[local\] timer-bound floor: 7000 ms, the smaller of jest 7000 ms and provino:jest 7090 ms \(the tests' own real timers and child processes, in band; longest file src\/slow\.test\.ts 7000 ms; all files 21\.0 s over 12 slots\); warm 0\.909 of Jest's CI upper bound 7700 ms; cold 0\.909 of 7700 ms; information only, no bar moves/,
  },
  {
    // Jest's CI upper bound is 7700 ms on both cache states; this floor is longer than that.
    name: "a floor above Jest's wall",
    results: timerResults(),
    floors: [floorOf([reading('jest', 7800), reading('provino:jest', 7900)])],
    line: /warm: floor 7800 ms exceeds Jest's wall 7700 ms, so it is an over-count; cold: floor 7800 ms exceeds Jest's wall 7700 ms, so it is an over-count/,
  },
  ...FLOOR_PROBLEM.map(([name, floors]) => ({
    name: `a floor that is not usable: ${name}`,
    results: timerResults(),
    floors,
    line: /timer-bound floor: not measured \(.+\)$/m,
  })),
  {
    name: 'a usable floor and no Jest result',
    results: timerResults().filter((entry) => entry.subject.runner !== 'jest'),
    floors: [TIMER_FLOOR],
    line: /warm: no Jest result to compare the floor with; cold: no Jest result to compare the floor with/,
  },
]

for (const { name, results, floors, line } of FLOOR_CASES) {
  test(`the floor line for ${name} is information and moves no bar`, () => {
    const verdict = floorVerdict(results, floors)
    const without = floorVerdict(results, undefined)
    const suite = firstOf(verdict)
    assert.equal(suite.warm.limit, 1)
    assert.equal(suite.cold.limit, 1)
    assert.equal(suite.warm.ok, firstOf(without).warm.ok)
    assert.equal(suite.cold.ok, firstOf(without).cold.ok)
    assert.deepEqual(verdict.failures, without.failures)
    assert.match(formatKillCheck(verdict).join('\n'), line)
  })
}

test('a synthetic suite has no floor pass, so it prints no floor line', () => {
  assert.doesNotMatch(formatKillCheck(verdictOf(passing())).join('\n'), /floor/)
})

test('a miss over 1.00 stays a miss whatever the floor says', () => {
  const results = suiteResults('timer-bound', { jest: 100, realm: 101 })
  const verdict = floorVerdict(results, [floorOf([reading('jest', 90), reading('p', 90)])])
  assert.equal(firstOf(verdict).warm.limit, 1)
  assert.equal(firstOf(verdict).warm.ok, false)
  assert.match(verdict.failures.join('\n'), /timer-bound warm: .*upper bound 1\.010 is above 1\.00/)
})

test('the suite floor is the smaller of the two readings', () => {
  const suite = firstOf(
    floorVerdict(timerResults(10000), [floorOf([reading('jest', 9000), reading('p', 4000)])]),
  )
  assert.deepEqual(suite.floor && 'floorMs' in suite.floor ? suite.floor.floorMs : undefined, 4000)
})

// The targets (0.50 warm, 0.80 cold) are held to the CI's upper bound, like the gate, and never
// reach the verdict.
const targetRow = (warmWall: number, coldWall: number): string =>
  formatKillCheck(
    verdictOf(
      suiteResults(
        'app-500',
        { jest: 100, realm: warmWall, registry: 30, none: 20 },
        { jest: 100, realm: coldWall, registry: 40, none: 30 },
      ),
    ),
  ).join('\n')

test('an upper bound of exactly 0.50 warm and 0.80 cold meets the targets', () => {
  const verdict = verdictOf(
    suiteResults(
      'app-500',
      { jest: 100, realm: 50, registry: 30, none: 20 },
      { jest: 100, realm: 80, registry: 40, none: 30 },
    ),
  )
  assert.equal(measuredOf(verdict)[0]?.warm.targetMet, true)
  assert.equal(measuredOf(verdict)[0]?.cold.targetMet, true)
  assert.match(targetRow(50, 80), /pass +0\.50: met +0\.800 .* reported +0\.80: met$/m)
})

test('a hair over a target is not met and prints the digits that tell it from the target', () => {
  const verdict = verdictOf(
    suiteResults(
      'app-500',
      { jest: 100, realm: 50.01, registry: 30, none: 20 },
      { jest: 100, realm: 80.01, registry: 40, none: 30 },
    ),
  )
  assert.equal(measuredOf(verdict)[0]?.warm.targetMet, false)
  assert.equal(measuredOf(verdict)[0]?.cold.targetMet, false)
  assert.equal(verdict.outcome, 'GO')
  const text = formatKillCheck(verdict).join('\n')
  assert.match(text, /0\.50: not met \(upper bound 0\.5001\)/)
  assert.match(text, /0\.80: not met \(upper bound 0\.8001\)/)
  // a miss that doesn't round onto the target prints no extra digits
  assert.doesNotMatch(targetRow(60, 90), /upper bound/)
  assert.match(targetRow(60, 90), /0\.50: not met +0\.900 .*0\.80: not met$/m)
})

test('a missing or failed result prints no ratio in the target column', () => {
  const failed = passing().map((entry) =>
    entry.cache === 'warm' && entry.subject.isolation === 'realm' ? { ...entry, ok: false } : entry,
  )
  assert.match(
    formatKillCheck(verdictOf(failed)).join('\n'),
    /no ratio +<=1\.00 FAIL +0\.50: no ratio +0\.400/,
  )
  const noJest = passing().filter((entry) => entry.subject.runner !== 'jest')
  const text = formatKillCheck(verdictOf(noJest)).join('\n')
  assert.match(text, /<=1\.00 FAIL +0\.50: no ratio +no ratio +reported FAIL +0\.80: no ratio/)
})
