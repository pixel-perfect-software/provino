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
import { parityOf, testRecord } from './internal/test-helpers.ts'
import {
  chooseBar,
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

test('the criterion is D5 and R2, as fixed numbers', () => {
  assert.deepEqual(KILL_CRITERION, {
    warmMaxRatio: 0.5,
    coldMaxRatio: 0.8,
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

test('warm: exactly 0.50 passes, a hair over fails', () => {
  const at = verdictOf(suiteResults('app-500', { jest: 100, registry: 50, none: 50 }, FINE_COLD))
  assert.equal(measuredOf(at)[0]?.warm.ok, true)
  assert.equal(at.outcome, 'GO')
  const over = verdictOf(
    suiteResults('app-500', { jest: 100, registry: 50.1, none: 50 }, FINE_COLD),
  )
  assert.equal(measuredOf(over)[0]?.warm.ok, false)
  assert.equal(over.outcome, 'NO-GO')
  assert.match(over.failures.join('\n'), /app-500 warm: .*upper bound 0\.501 is above 0\.50/)
})

test('cold: exactly 0.80 passes, a hair over fails', () => {
  const warm: Walls = { jest: 100, registry: 10, none: 10 }
  const at = verdictOf(suiteResults('app-500', warm, { jest: 100, registry: 80, none: 80 }))
  assert.equal(measuredOf(at)[0]?.cold.ok, true)
  assert.equal(at.outcome, 'GO')
  const over = verdictOf(suiteResults('app-500', warm, { jest: 100, registry: 80.1, none: 80 }))
  assert.equal(measuredOf(over)[0]?.cold.ok, false)
  assert.equal(over.outcome, 'NO-GO')
})

test('a median ratio under the limit with an upper bound over it is NO-GO', () => {
  const noisy = [30, 30, 30, 30, 45, 45, 45, 60, 60, 60]
  const verdict = verdictOf(
    suiteResults('app-500', { jest: 100, registry: noisy, none: 45 }, FINE_COLD),
  )
  const warm = measuredOf(verdict)[0]?.warm
  assert.ok(warm?.ratio)
  assert.ok(warm.ratio.ratio <= 0.5, `median ratio ${warm.ratio.ratio}`)
  assert.ok(warm.ratio.high > 0.5, `upper bound ${warm.ratio.high}`)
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
  assert.equal(verdict.outcome, 'GO')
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

test('redesign is false on one suite failing speed and true on two', () => {
  const both: KillCheckSuite[] = [{ name: 'app-500' }, { name: 'other' }]
  const parity = new Map([
    ['app-500', parityOf(10, 10)],
    ['other', parityOf(10, 10)],
  ])
  const slow = (bench: string) => suiteResults(bench, { jest: 100, registry: 90 })
  const fast = (bench: string) => suiteResults(bench, { jest: 100, registry: 30 })
  // registry/none on app-500 stays under 3.0 either way
  const none = suiteResults('app-500', { none: 90 })
  const one = verdictOf([...slow('app-500'), ...fast('other'), ...none], { suites: both, parity })
  assert.equal(one.redesign, false)
  assert.equal(one.speedFailedSuites, 1)
  const two = verdictOf([...slow('app-500'), ...slow('other'), ...none], { suites: both, parity })
  assert.equal(two.redesign, true)
  assert.match(
    formatKillCheck(two).join('\n'),
    /R6: the speed condition failed on 2 suites, so Phase 1 stops for a redesign/,
  )
  assert.doesNotMatch(formatKillCheck(one).join('\n'), /redesign/)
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
      { jest: 100, realm: 60, registry: 30, none: 20 },
      { jest: 100, realm: 40, registry: 40, none: 30 },
    ),
  )
  assert.equal(verdict.outcome, 'NO-GO')
  assert.match(
    verdict.failures.join('\n'),
    /app-500 warm: the 95% CI's upper bound 0\.6.* is above 0\.50/,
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

test('redesign counts only a real speed miss, never a missing result or a dry run', () => {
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
  assert.equal(broken.redesign, false)
  const missing = verdictOf(none, { suites: both, parity })
  assert.equal(missing.outcome, 'NO-GO')
  assert.equal(missing.redesign, false)

  const slow = (bench: string) => suiteResults(bench, { jest: 100, registry: 90 })
  const slowNone = suiteResults('app-500', { none: 90 })
  const over = verdictOf([...slow('app-500'), ...slow('other'), ...slowNone], {
    suites: both,
    parity,
  })
  assert.equal(over.speedFailedSuites, 2)
  assert.equal(over.redesign, true)
  assert.match(
    formatKillCheck(over).join('\n'),
    /stops for a redesign \(Track 2\)\. \(provisional: only a pinned run of all 7 decides that\)/,
  )
  const dry = verdictOf([...slow('app-500'), ...slow('other'), ...slowNone], {
    suites: both,
    parity,
    dryRun: true,
  })
  assert.equal(dry.redesign, false)
  assert.doesNotMatch(formatKillCheck(dry).join('\n'), /redesign/)
})

test('failure text never rounds a miss onto the limit', () => {
  // 3599/4000 is 89.975%, which toFixed(1) prints as 90.0%
  const low = verdictOf(passing(), { parity: new Map([['app-500', parityOf(3599, 4000)]]) })
  assert.equal(low.outcome, 'NO-GO')
  const lowText = [...low.failures, ...formatKillCheck(low)].join('\n')
  assert.doesNotMatch(lowText, /\b90\.0%/)
  assert.match(lowText, /\(89\.98%\), below 90%/)
  assert.match(lowText, /89\.98% \(3599\/4000\) FAIL/)

  // 0.500004 prints as 0.500, over the 0.50 limit
  const warm = verdictOf(
    suiteResults('app-500', { jest: 1000000, registry: 500004, none: 500004 }, FINE_COLD),
  )
  assert.equal(warm.outcome, 'NO-GO')
  const warmText = [...warm.failures, ...formatKillCheck(warm)].join('\n')
  assert.match(warmText, /upper bound 0\.500004 is above 0\.50/)
  assert.match(warmText, /0\.500 \(0\.500-0\.500004\) +<=0\.50 FAIL/)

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

test('a ratio of 1.0 is NO-GO', () => {
  const verdict = verdictOf(suiteResults('app-500', { jest: 100, registry: 100, none: 100 }), {
    dryRun: true,
  })
  assert.equal(verdict.outcome, 'NO-GO')
  assert.equal(measuredOf(verdict)[0]?.warm.ratio?.ratio, 1)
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
    /\[local\] suite +parity \(>=90%\) +warm ratio \(95% CI\) +warm bar +cold ratio \(95% CI\) +cold bar/,
  )
  assert.match(
    text,
    /app-500 +100\.0% \(4000\/4000\) +0\.300 \(0\.300-0\.300\) +<=0\.50 pass +0\.400 \(0\.400-0\.400\) +<=0\.80 pass/,
  )
  assert.match(
    text,
    /mock-heavy-500 +100\.0% \(2000\/2000\) +0\.350 \(0\.350-0\.350\) +<=0\.50 pass +0\.450 \(0\.450-0\.450\) +<=0\.80 pass/,
  )
  assert.match(text, /jest-extended +PENDING: corpus repo/)
  assert.equal(text.match(/ {2}PENDING:/g)?.length, 5)
  assert.match(
    text,
    /isolation app-500 registry\/none warm: median ratio 1\.500 \(95% CI 1\.500-1\.500\), <=3\.0 pass/,
  )
  assert.match(text, /isolation app-500 registry\/none cold: median ratio 1\.333/)
  assert.match(text, /\[local\] VERDICT: GO, PROVISIONAL \(local\)$/m)
  assert.match(text, /2 of 7 suites measured, 5 PENDING: only a pinned run of all 7 decides GO\./)

  const slow = suiteResults('app-500', { jest: 100, registry: 100, none: 100 })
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

// The floor (the wait no runner can shorten): the corpus suites' bar moves from D5's only where the
// floor makes it unreachable.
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

test('a record with no floors keeps D5 on every suite', () => {
  const verdict = floorVerdict(timerResults(), undefined)
  const suite = firstOf(verdict)
  assert.equal(suite.warm.bar, 'd5')
  assert.equal(suite.warm.limit, 0.5)
  assert.equal(suite.cold.limit, 0.8)
  assert.equal(verdict.outcome, 'NO-GO')
  assert.match(
    formatKillCheck(verdict).join('\n'),
    /timer-bound floor: not measured \(no floor was recorded\); D5's bars kept/,
  )
  // A synthetic suite has no floor pass, so it prints no floor line.
  const synthetic = formatKillCheck(verdictOf(passing())).join('\n')
  assert.doesNotMatch(synthetic, /floor/)
})

test('a floor over D5 holds the suite to no slower than Jest, and says why', () => {
  const verdict = floorVerdict(timerResults(), [TIMER_FLOOR])
  const suite = firstOf(verdict)
  assert.equal(suite.warm.bar, 'floor')
  assert.equal(suite.warm.limit, 1)
  assert.equal(suite.cold.bar, 'floor')
  assert.equal(suite.warm.ok, true)
  assert.equal(suite.cold.ok, true)
  assert.deepEqual(
    verdict.failures.filter((failure) => failure.startsWith('timer-bound')),
    [],
  )
  const text = formatKillCheck(verdict).join('\n')
  assert.match(text, /warm bar +.*cold bar/)
  assert.match(text, /<=1\.00 floor pass/)
  assert.match(
    text,
    /\[local\] timer-bound floor: 7000 ms, the smaller of jest 7000 ms and provino:jest 7090 ms \(the tests' own real timers and child processes, in band; longest file src\/slow\.test\.ts 7000 ms; all files 21\.0 s over 12 slots\); warm 0\.909 of Jest's CI upper bound 7700 ms, over 0\.50, so held to no slower than Jest \(<=1\.00\); cold 0\.909 of 7700 ms, over 0\.80, so held to no slower than Jest \(<=1\.00\)/,
  )
})

test('a floor ratio of exactly the D5 limit keeps D5; a hair over moves to 1.00', () => {
  const at = floorVerdict(timerResults(100, 40), [floorOf([reading('jest', 50), reading('p', 50)])])
  assert.equal(firstOf(at).warm.bar, 'd5')
  const over = floorVerdict(timerResults(100, 40), [
    floorOf([reading('jest', 50.1), reading('p', 50.1)]),
  ])
  assert.equal(firstOf(over).warm.bar, 'floor')
  assert.equal(firstOf(over).warm.limit, 1)
})

test('warm and cold choose their bar separately', () => {
  const results = suiteResults(
    'timer-bound',
    { jest: 7700, realm: 7500 },
    { jest: 20000, realm: 8000 },
  )
  const suite = firstOf(floorVerdict(results, [TIMER_FLOOR]))
  assert.equal(suite.warm.bar, 'floor')
  assert.equal(suite.cold.bar, 'd5')
  assert.equal(suite.cold.limit, 0.8)
  const text = formatKillCheck(floorVerdict(results, [TIMER_FLOOR])).join('\n')
  assert.match(text, /cold 0\.350 of 20000 ms, at most 0\.80, so D5's bar is kept/)
})

test('the suite floor is the smaller of the two readings', () => {
  const suite = firstOf(
    floorVerdict(timerResults(10000), [floorOf([reading('jest', 9000), reading('p', 4000)])]),
  )
  // 4000 / 10000 is under 0.50, so D5 holds (9000 / 10000 would not).
  assert.equal(suite.warm.bar, 'd5')
  assert.deepEqual(suite.floor && 'floorMs' in suite.floor ? suite.floor.floorMs : undefined, 4000)
})

test('a floor that is not usable keeps D5 and says why', () => {
  const bad: readonly [string, readonly BenchFloor[]][] = [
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
  for (const [name, floors] of bad) {
    const verdict = floorVerdict(timerResults(), floors)
    const suite = firstOf(verdict)
    assert.equal(suite.warm.bar, 'd5', name)
    assert.equal(suite.warm.limit, 0.5, name)
    assert.match(
      formatKillCheck(verdict).join('\n'),
      /timer-bound floor: not measured \(.+\); D5's bars kept/,
      name,
    )
  }
})

test('a floor bar that is missed is a real speed miss and counts toward a redesign', () => {
  const results = [
    ...suiteResults('timer-bound', { jest: 100, realm: 101 }),
    ...suiteResults('other-bound', { jest: 100, realm: 101 }),
  ]
  const floors = [
    floorOf([reading('jest', 90), reading('p', 90)]),
    floorOf([reading('jest', 90), reading('p', 90)], 'other-bound'),
  ]
  const verdict = floorVerdict(
    results,
    floors,
    [...CORPUS, { name: 'other-bound', source: 'corpus' }],
    new Map([
      ['timer-bound', parityOf(100, 100)],
      ['other-bound', parityOf(100, 100)],
    ]),
  )
  assert.equal(verdict.outcome, 'NO-GO')
  assert.equal(firstOf(verdict).warm.limit, 1)
  assert.equal(verdict.speedFailedSuites, 2)
  assert.equal(verdict.redesign, true)
  assert.match(verdict.failures.join('\n'), /timer-bound warm: .*upper bound 1\.010 is above 1\.00/)
})

test('chooseBar only ever returns D5 or 1.00, never below D5', () => {
  const floors = [
    undefined,
    Number.NaN,
    -1,
    0,
    1,
    49,
    50,
    51,
    79,
    80,
    81,
    100,
    1000,
    Number.POSITIVE_INFINITY,
  ]
  const walls = [undefined, Number.NaN, 0, -5, 1, 100, 1000]
  for (const d5 of [0.5, 0.8]) {
    for (const floor of floors) {
      for (const wall of walls) {
        const bar = chooseBar(d5, floor, wall)
        assert.ok(bar.limit === d5 || bar.limit === 1, `${d5} ${floor} ${wall}`)
        assert.ok(bar.limit >= d5)
        if (bar.bar === 'floor') {
          assert.ok(floor !== undefined && wall !== undefined && floor / wall > d5)
        }
      }
    }
  }
  assert.deepEqual(chooseBar(0.5, 70, 100), { limit: 1, bar: 'floor', floorRatio: 0.7 })
  assert.deepEqual(chooseBar(0.5, 50, 100), { limit: 0.5, bar: 'd5', floorRatio: 0.5 })
  assert.deepEqual(chooseBar(0.5, undefined, 100), { limit: 0.5, bar: 'd5' })
})

test('a floor with no Jest result still fails with no ratio', () => {
  const results = timerResults().filter((entry) => entry.subject.runner !== 'jest')
  const verdict = floorVerdict(results, [TIMER_FLOOR])
  assert.equal(firstOf(verdict).warm.bar, 'd5')
  assert.match(verdict.failures.join('\n'), /timer-bound warm: no Jest result/)
})
