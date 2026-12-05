// `provino-harness diff` on the sample's recorded runs (no runner starts). The exit codes are
// checked on the CLI as a child process; what goes to which stream, in process with a collector,
// because `runProcess` merges the two.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, test } from 'provino'
import type { ParityReport } from '../diff.ts'
import { parseCommandLine } from '../internal/cli-args.ts'
import { runProcess } from '../run-process.ts'
import { makeFile, makeRun, makeTest } from '../test-support.ts'
import { type DiffCommandOptions, diffCommand } from './diff.ts'

const PACKAGE_DIR = path.resolve(import.meta.dirname, '..', '..')
const CLI = path.join(PACKAGE_DIR, 'src', 'cli.ts')
const RECORDED = path.join(PACKAGE_DIR, 'sample', '__recorded__')
const JEST = path.join(RECORDED, 'jest.normalized.json')
const VITEST = path.join(RECORDED, 'vitest.normalized.json')
const TODAY = '2026-11-07'

let dir = ''
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'provino-harness-diff-'))
})
afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** The CLI as a child process, in its own process group with a deadline. */
async function cli(...args: string[]): Promise<{ code: number | null; output: string }> {
  const result = await runProcess(
    process.execPath,
    ['--conditions=provino-source', CLI, 'diff', ...args],
    { cwd: PACKAGE_DIR, env: process.env, timeoutMs: 60_000, tailChars: 1_000_000 },
  )
  assert.equal(result.timedOut, false)
  return { code: result.exitCode, output: result.output }
}

/** The command in process: its exit code, stdout and stderr apart. */
async function inProcess(
  ...args: string[]
): Promise<{ code: number; report: ParityReport | undefined; stderr: string }> {
  return inProcessWith({}, ...args)
}

async function inProcessWith(
  options: DiffCommandOptions,
  ...args: string[]
): Promise<{ code: number; report: ParityReport | undefined; stderr: string }> {
  const command = parseCommandLine(['diff', ...args])
  assert.equal(command.command, 'diff')
  if (command.command !== 'diff') throw new Error('unreachable')
  let stdout = ''
  let stderr = ''
  const code = await diffCommand(
    command,
    {
      out: (text) => {
        stdout += text
      },
      err: (text) => {
        stderr += text
      },
    },
    options,
  )
  const report = stdout === '' ? undefined : (JSON.parse(stdout) as ParityReport)
  return { code, report, stderr }
}

test('without exclusions, --min 1 exits 1 and --min 0.5 exits 0 (the CLI)', async () => {
  const strict = await cli('--ref', JEST, '--cand', VITEST, '--mode', 'matcher', '--min', '1')
  assert.equal(strict.code, 1)
  assert.match(strict.output, /status parity .* is below --min 1/)
  const lenient = await cli('--ref', JEST, '--cand', VITEST, '--mode', 'matcher', '--min', '0.5')
  assert.equal(lenient.code, 0)
  assert.match(lenient.output, /^PASS$/m)
})

const CALIBRATED = ['--mode', 'matcher', '--calibration', '--min', '1', '--max-diffs', '0']
const SAMPLE_EXCLUSIONS = path.join(PACKAGE_DIR, 'sample', 'exclusions.json')

test('T12.5/T12.6: the calibrated diff of the sample passes with its 4 rules (the CLI)', async () => {
  const outcome = await cli(
    '--ref',
    JEST,
    '--cand',
    VITEST,
    '--exclusions',
    SAMPLE_EXCLUSIONS,
    ...CALIBRATED,
  )
  assert.equal(outcome.code, 0, outcome.output)
  assert.match(outcome.output, /^PASS$/m)
})

test('T12.6: without any one of the 4 rules, the calibrated diff fails (the CLI)', async () => {
  const { rules } = JSON.parse(await readFile(SAMPLE_EXCLUSIONS, 'utf8')) as {
    rules: { id: string }[]
  }
  assert.equal(rules.length, 4)
  for (const removed of rules) {
    const file = path.join(dir, `without-${removed.id.replaceAll('/', '-')}.json`)
    await writeFile(file, JSON.stringify({ rules: rules.filter((r) => r !== removed) }))
    const outcome = await cli('--ref', JEST, '--cand', VITEST, '--exclusions', file, ...CALIBRATED)
    assert.equal(outcome.code, 1, `without ${removed.id}`)
    assert.match(outcome.output, /^FAIL$/m, removed.id)
  }
})

test('bad usage or an unreadable run exits 2 (the CLI)', async () => {
  const usage = await cli('--ref', JEST)
  assert.equal(usage.code, 2)
  assert.match(usage.output, /--cand is required/)
  const missing = await cli('--ref', JEST, '--cand', path.join(dir, 'nope.json'))
  assert.equal(missing.code, 2)
  assert.match(missing.output, /can't read the candidate run/)
  const invalid = path.join(dir, 'invalid.json')
  await writeFile(invalid, '{"schemaVersion":1}')
  const unreadable = await cli('--ref', JEST, '--cand', invalid)
  assert.equal(unreadable.code, 2)
  assert.match(unreadable.output, /HARNESS_RESULT_INVALID/)
})

test('the ParityReport goes to stdout as JSON, the summary table to stderr', async () => {
  const outcome = await inProcess('--ref', JEST, '--cand', VITEST, '--min', '0', '--console')
  assert.equal(outcome.code, 0)
  const report = outcome.report
  assert.ok(report !== undefined)
  assert.equal(report.messageMode, 'exact')
  assert.deepEqual(report.reference, {
    runner: 'jest',
    runnerVersion: '30.5.2',
    suite: 'harness/sample',
  })
  assert.equal(report.candidate.runner, 'vitest')
  assert.ok(report.counts.referenceTests >= 63)
  for (const label of ['status parity', 'message parity', 'snapshot parity', 'suite pass']) {
    assert.match(outcome.stderr, new RegExp(`^${label} `, 'm'), label)
  }
  assert.doesNotMatch(outcome.stderr, /"statusParity"/, 'the JSON is not on stderr')
})

test('--max-diffs fails a run with more unexplained diffs than it allows', async () => {
  const outcome = await inProcess('--ref', JEST, '--cand', VITEST, '--min', '0', '--max-diffs', '0')
  assert.equal(outcome.code, 1)
  assert.match(outcome.stderr, /diffs no rule explains, more than --max-diffs 0/)
})

test('an empty comparison fails: no vacuous 1.0', async () => {
  const empty = path.join(dir, 'empty.json')
  await writeFile(empty, JSON.stringify(makeRun([])))
  const outcome = await inProcess('--ref', empty, '--cand', empty)
  assert.equal(outcome.code, 1)
  assert.match(outcome.stderr, /HARNESS_EMPTY_COMPARISON/)
  assert.equal(outcome.report?.statusParity, 1)
})

test('R2: exclusions must expire within 90 days, and may remove at most --max-excluded of T', async () => {
  const tests = Array.from({ length: 10 }, (_, i) => makeTest('a.test.ts', [`t${i}`]))
  const ref = path.join(dir, 'ref.json')
  const cand = path.join(dir, 'cand.json')
  await writeFile(ref, JSON.stringify(makeRun([makeFile('a.test.ts', tests)])))
  const changed = tests.map((t, i) => (i === 0 ? { ...t, status: 'skipped' as const } : t))
  await writeFile(cand, JSON.stringify(makeRun([makeFile('a.test.ts', changed)])))
  const rules = path.join(dir, 'rules.json')
  const rule = { id: 'div/t0', reason: 'r', kinds: ['status'], keyGlob: 'a.test.ts::t0#0' }
  const base = ['--ref', ref, '--cand', cand, '--exclusions', rules, '--today', TODAY]
  await writeFile(rules, JSON.stringify({ rules: [{ ...rule, expires: '2026-12-01' }] }))
  const capped = await inProcess(...base)
  assert.equal(capped.code, 1, '1 of 10 is over the 2% cap')
  assert.match(capped.stderr, /exclude 1 of 10 reference tests, more than --max-excluded 0.02/)
  assert.equal((await inProcess(...base, '--max-excluded', '0.1')).code, 0)
  await writeFile(rules, JSON.stringify({ rules: [rule] }))
  const undated = await inProcess(...base)
  assert.equal(undated.code, 2)
  assert.match(undated.stderr, /HARNESS_EXCLUSIONS_INVALID: .*no "expires"/)
  assert.equal((await inProcess(...base, '--calibration')).code, 0, '--calibration lifts both')
})

test('a flaky list leaves its tests out of T', async () => {
  const ref = path.join(dir, 'flaky-ref.json')
  const cand = path.join(dir, 'flaky-cand.json')
  const file = (x: 'passed' | 'skipped') =>
    makeFile('a.test.ts', [
      makeTest('a.test.ts', ['x'], { status: x }),
      makeTest('a.test.ts', ['y']),
    ])
  await writeFile(ref, JSON.stringify(makeRun([file('passed')])))
  await writeFile(cand, JSON.stringify(makeRun([file('skipped')])))
  const flaky = path.join(dir, 'flaky.json')
  await writeFile(flaky, JSON.stringify({ keys: ['a.test.ts::x#0'] }))
  // D65: the flaky list counts toward R2's 2% cap, so 1 of 2 needs a looser --max-excluded.
  const outcome = await inProcess(
    '--ref',
    ref,
    '--cand',
    cand,
    '--flaky',
    flaky,
    '--max-excluded',
    '0.5',
  )
  assert.equal(outcome.code, 0)
  assert.equal(outcome.report?.counts.flaky, 1)
  assert.equal(outcome.report?.counts.comparedTests, 1)
})

test('D65: flaky-list tests alone count toward --max-excluded, over the reference tests', async () => {
  const tests = Array.from({ length: 10 }, (_, i) => makeTest('a.test.ts', [`t${i}`]))
  const ref = path.join(dir, 'flaky-only-ref.json')
  await writeFile(ref, JSON.stringify(makeRun([makeFile('a.test.ts', tests)])))
  const flaky = path.join(dir, 'flaky-only.json')
  await writeFile(flaky, JSON.stringify({ keys: ['a.test.ts::t0#0'] }))
  const base = ['--ref', ref, '--cand', ref, '--flaky', flaky]
  const over = await inProcess(...base)
  assert.equal(over.code, 1, '1 flaky of 10 is over the 2% cap with no rule at all')
  assert.match(over.stderr, /exclude 1 of 10 reference tests, more than --max-excluded 0.02/)
  assert.equal((await inProcess(...base, '--max-excluded', '0.1')).code, 0)
  assert.equal((await inProcess(...base, '--calibration')).code, 0, '--calibration lifts the cap')
})

test('D65: rule exclusions and flaky tests are summed against the cap', async () => {
  const tests = Array.from({ length: 100 }, (_, i) => makeTest('a.test.ts', [`t${i}`]))
  const ref = path.join(dir, 'sum-ref.json')
  const cand = path.join(dir, 'sum-cand.json')
  await writeFile(ref, JSON.stringify(makeRun([makeFile('a.test.ts', tests)])))
  const changed = tests.map((t, i) => (i === 0 ? { ...t, status: 'skipped' as const } : t))
  await writeFile(cand, JSON.stringify(makeRun([makeFile('a.test.ts', changed)])))
  const rules = path.join(dir, 'sum-rules.json')
  await writeFile(
    rules,
    JSON.stringify({
      rules: [
        {
          id: 'div/t0',
          reason: 'r',
          kinds: ['status'],
          keyGlob: 'a.test.ts::t0#0',
          expires: '2026-12-01',
        },
      ],
    }),
  )
  const flaky = path.join(dir, 'sum-flaky.json')
  await writeFile(flaky, JSON.stringify({ keys: ['a.test.ts::t1#0', 'a.test.ts::t2#0'] }))
  const base = ['--ref', ref, '--cand', cand, '--exclusions', rules, '--today', TODAY]
  assert.equal((await inProcess(...base)).code, 0, '1 rule exclusion of 100 is under 2%')
  const both = await inProcess(...base, '--flaky', flaky)
  assert.equal(both.code, 1, '1 rule + 2 flaky = 3 of 100 is over 2%')
  assert.match(both.stderr, /exclude 3 of 100 reference tests/)
})

test("--suite reads the subject's committed exclusions and flaky list, as the spelled-out flags do", async () => {
  const tests = Array.from({ length: 100 }, (_, i) => makeTest('a.test.ts', [`t${i}`]))
  const ref = path.join(dir, 'suite-ref.json')
  const cand = path.join(dir, 'suite-cand.json')
  await writeFile(ref, JSON.stringify(makeRun([makeFile('a.test.ts', tests)])))
  const changed = tests.map((t, i) =>
    i === 0 || i === 1 ? { ...t, status: 'skipped' as const } : t,
  )
  await writeFile(cand, JSON.stringify(makeRun([makeFile('a.test.ts', changed)])))
  // The committed files, in a corpus directory of their own.
  const corpusDir = path.join(dir, 'corpus')
  const subjectDir = path.join(corpusDir, 'jest-extended')
  await mkdir(subjectDir, { recursive: true })
  const rules = path.join(subjectDir, 'exclusions.json')
  const flaky = path.join(subjectDir, 'flaky.json')
  await writeFile(
    rules,
    JSON.stringify({
      rules: [
        {
          id: 'div/t0',
          reason: 'r',
          kinds: ['status'],
          keyGlob: 'a.test.ts::t0#0',
          expires: '2026-12-01',
        },
      ],
    }),
  )
  await writeFile(flaky, JSON.stringify({ keys: ['a.test.ts::t1#0'] }))
  const bars = ['--today', TODAY, '--max-excluded', '0.02']
  const bySuite = await inProcessWith(
    { corpusDir },
    '--ref',
    ref,
    '--cand',
    cand,
    '--suite',
    'jest-extended',
    ...bars,
  )
  const spelled = await inProcess(
    '--ref',
    ref,
    '--cand',
    cand,
    '--exclusions',
    rules,
    '--flaky',
    flaky,
    ...bars,
  )
  assert.equal(bySuite.code, 0, bySuite.stderr)
  assert.equal(spelled.code, bySuite.code)
  assert.deepEqual(bySuite.report, spelled.report)
  assert.equal(bySuite.report?.counts.flaky, 1)
  assert.equal(bySuite.report?.counts.excluded, 2, 'one rule and one flaky test')
  assert.equal(bySuite.stderr, spelled.stderr)
})

test('--suite refuses a subject with no flaky.json, as self-diff and gate do', async () => {
  const run = path.join(dir, 'suite-bare.json')
  await writeFile(
    run,
    JSON.stringify(makeRun([makeFile('a.test.ts', [makeTest('a.test.ts', ['t'])])])),
  )
  const outcome = await inProcessWith(
    { corpusDir: path.join(dir, 'no-such-corpus') },
    '--ref',
    run,
    '--cand',
    run,
    '--suite',
    'jest-extended',
  )
  assert.equal(outcome.code, 2)
  assert.equal(outcome.report, undefined)
  assert.match(
    outcome.stderr,
    /jest-extended: no flaky\.json; run "corpus flaky jest-extended" first/,
  )
})

test('--suite names a subject in the corpus manifest, or the command exits 2', async () => {
  const run = path.join(dir, 'suite-run.json')
  await writeFile(
    run,
    JSON.stringify(makeRun([makeFile('a.test.ts', [makeTest('a.test.ts', ['x'])])])),
  )
  const outcome = await inProcess('--ref', run, '--cand', run, '--suite', 'no-such-subject')
  assert.equal(outcome.code, 2)
  assert.match(outcome.stderr, /--suite no-such-subject is not a subject in the corpus manifest/)
})

test('--suite leaves passing-assertion counts out for a subject whose reference reports none', async () => {
  const counted = (n: number) =>
    makeRun([
      makeFile('a.test.ts', [
        makeTest('a.test.ts', ['t'], { passingAssertions: n }),
        makeTest('a.test.ts', ['u']),
      ]),
    ])
  const ref = path.join(dir, 'counts-ref.json')
  const cand = path.join(dir, 'counts-cand.json')
  await writeFile(ref, JSON.stringify(counted(1)))
  await writeFile(cand, JSON.stringify(counted(9)))
  const corpusDir = path.join(dir, 'counts-corpus')
  for (const id of ['prettier', 'jest-extended']) {
    await mkdir(path.join(corpusDir, id), { recursive: true })
    await writeFile(path.join(corpusDir, id, 'flaky.json'), JSON.stringify({ keys: [] }))
  }
  const bars = ['--today', TODAY, '--min', '0']
  const without = await inProcessWith(
    { corpusDir },
    '--ref',
    ref,
    '--cand',
    cand,
    '--suite',
    'prettier',
    ...bars,
  )
  assert.equal(without.code, 0, without.stderr)
  assert.deepEqual(without.report?.diffs, [])
  assert.equal(without.report?.assertionCountsCompared, false)
  assert.equal(without.report?.counts.assertionCountsSkipped, 0)
  const withCounts = await inProcessWith(
    { corpusDir },
    '--ref',
    ref,
    '--cand',
    cand,
    '--suite',
    'jest-extended',
    ...bars,
  )
  assert.deepEqual(
    withCounts.report?.diffs.map((d) => d.kind),
    ['passing-assertions'],
  )
})
