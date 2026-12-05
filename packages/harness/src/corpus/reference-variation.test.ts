// The reference runner's own variation, found from its runs (D247): a passing-assertion count that
// differs between reference runs, a console line whose count differs, and a file whose status only
// a flaky test changed. Each rule with the cases it must still catch. Runs are built here, no disk.
import { readFile } from 'node:fs/promises'
import type { NormalizedFile, NormalizedRun } from '@provino/types'
import { expect, test } from 'provino'
import { type DiffOptions, diffRuns } from '../diff.ts'
import { parseFlakyList } from '../exclusions.ts'
import { makeFile, makeRun, makeTest } from '../test-support.ts'
import { subjectFiles, writeSubjectFlaky } from './files.ts'
import { flakyList } from './flaky.ts'
import { buildGateReport, formatGateReport, gateSubject, referenceKeys } from './gate.ts'
import { selfDiff } from './self-diff.ts'
import { CORPUS, makeRepo, makeSubject, numbersFor, tempDir } from './test-support.ts'

const TODAY = '2026-12-04'
const A = 'src/a.test.js'
const B = 'src/b.test.js'
const ACT = 'The current testing environment is not configured to support act(...)'

const err = (text: string) => [{ stream: 'stderr' as const, text }]
const fail = { status: 'failed' as const, errors: [{ message: 'boom', raw: 'boom' }] }

function options(overrides: Partial<DiffOptions> = {}): DiffOptions {
  return {
    messageMode: 'exact',
    compareConsole: true,
    compareTrace: false,
    exclusions: [],
    ...overrides,
  }
}

/** Steady tests, so a flaky key or two stays under R2's 2% cap. */
function steady(count = 100): NormalizedFile {
  return makeFile(
    'src/steady.test.js',
    Array.from({ length: count }, (_, i) => makeTest('src/steady.test.js', [`s${i}`])),
  )
}

function withConsole(file: NormalizedFile, lines: readonly string[]): NormalizedFile {
  return { ...file, console: lines.flatMap(err) }
}

// (a): a file that fails in one run only because its one flaky test did.
function flipRuns(): NormalizedRun[] {
  const file = (flaky: 'passed' | 'failed') =>
    makeFile(A, [makeTest(A, ['steady']), makeTest(A, ['flaky'], flaky === 'failed' ? fail : {})])
  return [
    makeRun([steady(), file('passed')]),
    makeRun([steady(), file('failed')]),
    makeRun([steady(), file('passed')]),
  ]
}

// (b): one test, three expect calls, whose counts move between runs.
function countRuns(): NormalizedRun[] {
  const file = (counts: readonly number[]) =>
    makeFile(
      A,
      counts.map((passingAssertions, dupIndex) =>
        makeTest(A, ['counts'], { passingAssertions, dupIndex }),
      ),
    )
  return [
    makeRun([steady(), file([42, 42, 42])]),
    makeRun([steady(), file([3, 3, 42])]),
    makeRun([steady(), file([3, 3, 3])]),
  ]
}

// (c): a console line one run prints more often than the others.
function consoleRuns(): NormalizedRun[] {
  const file = (lines: readonly string[]) => withConsole(makeFile(A, [makeTest(A, ['t'])]), lines)
  return [
    makeRun([steady(), file(['steady line'])]),
    makeRun([steady(), file(['steady line', ACT])]),
    makeRun([steady(), file(['steady line'])]),
  ]
}

test('flakyList records count-flaky tests and console lines whose count differs, sorted', () => {
  expect(flakyList(countRuns())).toEqual({
    keys: [],
    assertionCounts: [`${A}::counts#0`, `${A}::counts#1`, `${A}::counts#2`],
    console: {},
  })
  expect(flakyList(consoleRuns())).toEqual({
    keys: [],
    assertionCounts: [],
    console: { [A]: [`stderr: ${ACT}`] },
  })
  expect(flakyList(flipRuns()).keys).toEqual([`${A}::flaky#0`])
})

test('a test already status-flaky is not listed again for its count', () => {
  const file = (status: 'passed' | 'failed', passingAssertions: number) =>
    makeFile(A, [makeTest(A, ['t'], { ...(status === 'failed' ? fail : {}), passingAssertions })])
  const list = flakyList([makeRun([file('passed', 2)]), makeRun([file('failed', 1)])])
  expect(list.keys).toEqual([`${A}::t#0`])
  expect(list.assertionCounts).toEqual([])
})

test('a count or a console line that never changes across reference runs is not listed', () => {
  const file = withConsole(makeFile(A, [makeTest(A, ['t'], { passingAssertions: 4 })]), ['x', 'x'])
  expect(flakyList([makeRun([file]), makeRun([file]), makeRun([file])])).toEqual({
    keys: [],
    assertionCounts: [],
    console: {},
  })
})

test('a count-flaky test keeps its status and messages compared and stays in T', () => {
  const [ref, other] = countRuns()
  const list = flakyList(countRuns())
  const opts = options({ flaky: list.keys, flakyAssertionCounts: list.assertionCounts })
  const report = diffRuns(ref as NormalizedRun, other as NormalizedRun, opts, TODAY)
  expect(report.diffs).toEqual([])
  expect(report.counts.assertionCountsSkipped).toBe(3)
  expect(report.counts.excluded).toBe(0)
  expect(report.counts.comparedTests).toBe(103)

  // The same test failing in the candidate is still a status diff.
  const failing = makeRun([
    steady(),
    makeFile(
      A,
      [0, 1, 2].map((dupIndex) =>
        makeTest(A, ['counts'], { ...fail, dupIndex, passingAssertions: 3 }),
      ),
    ),
  ])
  const broken = diffRuns(ref as NormalizedRun, failing, opts, TODAY)
  expect(broken.diffs.map((d) => d.kind)).toEqual(['file-status', 'status', 'status', 'status'])
})

test('a count that differs in the candidate but not across reference runs is still a diff', () => {
  const file = (n: number) => makeFile(A, [makeTest(A, ['t'], { passingAssertions: n })])
  const refs = [makeRun([file(2)]), makeRun([file(2)]), makeRun([file(2)])]
  const list = flakyList(refs)
  expect(list.assertionCounts).toEqual([])
  const report = diffRuns(
    refs[0] as NormalizedRun,
    makeRun([file(5)], { runner: 'provino:jest' }),
    options({ flaky: list.keys, flakyAssertionCounts: list.assertionCounts }),
    TODAY,
  )
  expect(report.diffs).toEqual([
    { key: `${A}::t#0`, kind: 'passing-assertions', ref: '2', cand: '5' },
  ])
  expect(report.counts.assertionCountsSkipped).toBe(0)
})

test('a console line whose count varies is left out of its file on both sides, and counted', () => {
  const [ref, other] = consoleRuns()
  const list = flakyList(consoleRuns())
  const report = diffRuns(
    ref as NormalizedRun,
    other as NormalizedRun,
    options({ flakyConsole: list.console }),
    TODAY,
  )
  expect(report.diffs).toEqual([])
  expect(report.counts.consoleLinesLeftOut).toBe(1)
})

test('a line left out in one file is still compared in another', () => {
  const list = flakyList(consoleRuns())
  const ref = makeRun([withConsole(makeFile(B, [makeTest(B, ['t'])]), [ACT])])
  const cand = makeRun([withConsole(makeFile(B, [makeTest(B, ['t'])]), [])])
  const report = diffRuns(ref, cand, options({ flakyConsole: list.console }), TODAY)
  expect(report.diffs.map((d) => [d.key, d.kind])).toEqual([[B, 'console']])
  expect(report.counts.consoleLinesLeftOut).toBe(0)
})

test('a console line stable across reference runs but missing in the candidate is still a diff', () => {
  const [ref] = consoleRuns()
  const list = flakyList(consoleRuns())
  const cand = makeRun([steady(), withConsole(makeFile(A, [makeTest(A, ['t'])]), [ACT])])
  const report = diffRuns(
    ref as NormalizedRun,
    cand,
    options({ flakyConsole: list.console }),
    TODAY,
  )
  expect(report.diffs).toEqual([{ key: A, kind: 'console', ref: 'stderr: steady line', cand: '' }])
  expect(report.counts.consoleLinesLeftOut).toBe(1)
})

test('a left-out line is dropped from per-test console too', () => {
  const file = (lines: readonly string[]) =>
    makeFile(A, [makeTest(A, ['t'], { console: lines.flatMap(err) })])
  const refs = [makeRun([file(['keep'])]), makeRun([file(['keep', ACT])])]
  const list = flakyList(refs)
  const report = diffRuns(
    refs[0] as NormalizedRun,
    refs[1] as NormalizedRun,
    options({ flakyConsole: list.console }),
    TODAY,
  )
  expect(report.diffs).toEqual([])
  expect(report.counts.consoleLinesLeftOut).toBe(1)
})

test('a file whose status only flaky tests changed is no file-status diff, and is counted', () => {
  const [ref, other] = flipRuns()
  const flaky = flakyList(flipRuns()).keys
  const report = diffRuns(ref as NormalizedRun, other as NormalizedRun, options({ flaky }), TODAY)
  expect(report.diffs).toEqual([])
  expect(report.suitePass).toBe(true)
  expect(report.counts.fileStatusFlaky).toBe(1)
  expect(report.counts.filesMatched).toBe(report.counts.files)
})

test('a crashed file is a file-status diff even when a flaky test is all that differs', () => {
  const [ref] = flipRuns()
  const flaky = flakyList(flipRuns()).keys
  const crashed = makeRun([
    steady(),
    makeFile(A, [makeTest(A, ['steady']), makeTest(A, ['flaky'], fail)], 'crashed'),
  ])
  const report = diffRuns(ref as NormalizedRun, crashed, options({ flaky }), TODAY)
  expect(report.diffs).toEqual([{ key: A, kind: 'file-status', ref: 'passed', cand: 'crashed' }])
  expect(report.counts.fileStatusFlaky).toBe(0)
})

test('a file with a status difference on a non-flaky test keeps its file-status diff', () => {
  const [ref] = flipRuns()
  const flaky = flakyList(flipRuns()).keys
  const cand = makeRun([
    steady(),
    makeFile(A, [makeTest(A, ['steady'], fail), makeTest(A, ['flaky'], fail)]),
  ])
  const report = diffRuns(ref as NormalizedRun, cand, options({ flaky }), TODAY)
  expect(report.diffs.map((d) => [d.key, d.kind])).toEqual([
    [A, 'file-status'],
    [`${A}::steady#0`, 'status'],
  ])
  expect(report.suitePass).toBe(false)
})

test('a file whose status changed with no flaky test differing keeps its file-status diff', () => {
  const [ref] = flipRuns()
  const flaky = flakyList(flipRuns()).keys
  // The flaky test passes in both; the file fails for a reason no test shows.
  const cand = makeRun([
    steady(),
    makeFile(A, [makeTest(A, ['steady']), makeTest(A, ['flaky'])], 'failed'),
  ])
  const report = diffRuns(ref as NormalizedRun, cand, options({ flaky }), TODAY)
  expect(report.diffs).toEqual([{ key: A, kind: 'file-status', ref: 'passed', cand: 'failed' }])
})

test('a file with no flaky key keeps its file-status diff', () => {
  const ref = makeRun([makeFile(A, [makeTest(A, ['t'])])])
  const cand = makeRun([makeFile(A, [makeTest(A, ['t'], fail)])])
  const report = diffRuns(ref, cand, options({ flaky: [`${B}::t#0`] }), TODAY)
  expect(report.diffs.map((d) => d.kind)).toEqual(['file-status', 'status'])
})

test('the self-diff passes on all three kinds of reference variation and says what each hid', () => {
  const runs = [0, 1, 2].map((i) =>
    makeRun([
      ...(flipRuns()[i] as NormalizedRun).files,
      ...(countRuns()[i] as NormalizedRun).files.map((f) => ({
        ...f,
        file: B,
        tests: f.tests.map((t) => ({ ...t, id: { ...t.id, file: B } })),
      })),
      ...(consoleRuns()[i] as NormalizedRun).files
        .filter((f) => f.file === A)
        .map((f) => ({
          ...f,
          file: 'src/c.test.js',
          tests: f.tests.map((t) => ({ ...t, id: { ...t.id, file: 'src/c.test.js' } })),
        })),
    ]),
  )
  const bare = selfDiff(runs, {
    exclusions: [],
    flaky: flakyList(runs).keys,
    today: TODAY,
    numbers: numbersFor(runs),
  })
  expect(bare.pass).toBe(false)
  // The file-status rule needs only the flaky keys; the count and console lines need the new lists.
  expect(bare.pairs[0]?.report.diffs.map((d) => d.kind)).toEqual([
    'passing-assertions',
    'passing-assertions',
    'console',
  ])

  const list = flakyList(runs)
  const result = selfDiff(runs, {
    exclusions: [],
    flaky: list.keys,
    flakyAssertionCounts: list.assertionCounts,
    flakyConsole: list.console,
    today: TODAY,
    numbers: numbersFor(runs),
  })
  expect(result.pass).toBe(true)
  const [first, second] = result.pairs
  expect(first?.report.counts).toMatchObject({
    assertionCountsSkipped: 3,
    consoleLinesLeftOut: 1,
    fileStatusFlaky: 1,
    excluded: 1,
  })
  expect(second?.report.counts).toMatchObject({
    assertionCountsSkipped: 3,
    consoleLinesLeftOut: 0,
    fileStatusFlaky: 0,
  })

  const row = gateSubject({
    repo: makeRepo(),
    subject: makeSubject(),
    install: undefined,
    metas: [],
    selfDiff: result,
    flaky: list.keys,
    exclusions: [],
    referenceKeys: referenceKeys(runs[0] as NormalizedRun),
  })
  expect(row.selfDiffs[0]).toMatchObject({
    assertionCountsSkipped: 3,
    consoleLinesLeftOut: 1,
    fileStatusFlaky: 1,
  })
  const text = formatGateReport(
    buildGateReport([row], { today: TODAY, normalizationRules: [], corpus: CORPUS }),
  )
  expect(text).toMatch(
    /^ {2}reference variation 1-2: assertion counts skipped 3, console lines left out 1, file statuses flaky tests explain 1$/m,
  )
})

test("parseFlakyList reads today's { keys } files unchanged and the new members", () => {
  expect(parseFlakyList('{"keys":["a.test.ts::x#0"]}', 'f.json')).toEqual({
    keys: ['a.test.ts::x#0'],
    assertionCounts: [],
    console: {},
  })
  expect(
    parseFlakyList(
      '{"keys":[],"assertionCounts":["a.test.ts::x#0"],"console":{"a.test.ts":["stderr: hi"]}}',
      'f.json',
    ),
  ).toEqual({
    keys: [],
    assertionCounts: ['a.test.ts::x#0'],
    console: { 'a.test.ts': ['stderr: hi'] },
  })
  for (const bad of [
    '{"keys":[],"assertionCounts":["a.test.ts"]}',
    '{"keys":[],"assertionCounts":"x"}',
    '{"keys":[],"console":[]}',
    '{"keys":[],"console":{"a.test.ts":"x"}}',
    '{"keys":[],"console":{"a.test.ts::x#0":["x"]}}',
    '{"keys":[],"console":{"a.test.ts":[1]}}',
  ]) {
    expect(() => parseFlakyList(bad, 'f.json'), bad).toThrow(
      expect.objectContaining({ code: 'HARNESS_FLAKY_INVALID' }),
    )
  }
})

test('flaky.json writes the new members only when they hold anything, sorted', async () => {
  const work = await tempDir('flaky-json')
  const corpusDir = await tempDir('flaky-json-corpus')
  await writeSubjectFlaky(
    'demo',
    { keys: ['b::x#0', 'a::x#0'], assertionCounts: [], console: {} },
    { workRoot: work, corpusDir },
  )
  const file = subjectFiles('demo', corpusDir).flaky
  expect(await readFile(file, 'utf8')).toBe('{\n  "keys": [\n    "a::x#0",\n    "b::x#0"\n  ]\n}\n')
  await writeSubjectFlaky(
    'demo',
    {
      keys: [],
      assertionCounts: ['z::t#1', 'z::t#0'],
      console: { 'z.js': ['b', 'a'], 'y.js': ['c'], 'x.js': [] },
    },
    { workRoot: work, corpusDir },
  )
  const text = await readFile(file, 'utf8')
  expect(JSON.parse(text)).toEqual({
    keys: [],
    assertionCounts: ['z::t#0', 'z::t#1'],
    console: { 'y.js': ['c'], 'z.js': ['a', 'b'] },
  })
  expect(Object.keys(JSON.parse(text).console)).toEqual(['y.js', 'z.js'])
  expect(parseFlakyList(text, file).assertionCounts).toEqual(['z::t#0', 'z::t#1'])
})
