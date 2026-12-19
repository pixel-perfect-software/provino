import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BenchRecord, BenchTuning } from '@provino/types'
import { test } from 'provino'
import { type CliDeps, runCli } from './commands.ts'
import type { CorpusHost } from './corpus-suite.ts'
import { BenchError } from './errors.ts'
import type { ExecOutcome, ExecRequest } from './exec.ts'
import { fakeCorpusHost, fakeReport, floorExec } from './internal/fake-corpus.ts'
import {
  assertBenchRecord,
  parityOf,
  pinnedRecordJson,
  scratch,
  speedRow,
  TUNED,
} from './internal/test-helpers.ts'
import { makeRepo } from './internal/test-repo.ts'
import type { StatusParity } from './parity.ts'

const START = Date.UTC(2026, 10, 2, 10, 11, 12)

// Timed runs a kill-check makes, each subject 1 warm-up + 10 warm + 5 cold: app-500 has 4 subjects
// (Jest, then Provino at realm, registry and none), mock-heavy-500 has 2, and each of the five
// corpus suites 2 (its own Jest, then the candidate).
const APP_500_CALLS = 64
const SYNTHETIC_CALLS = 96
const CORPUS_CALLS = 32
const ALL_CALLS = SYNTHETIC_CALLS + 5 * CORPUS_CALLS

interface Setup {
  readonly dir: string
  readonly out: string
  readonly calls: ExecRequest[]
  /** The floor pass's runs, which are untimed and not in `calls`. */
  readonly floorCalls: ExecRequest[]
  readonly stdout: string[]
  readonly stderr: string[]
  readonly clockReadsAtRun: number[]
  readonly deps: CliDeps
  run(argv: readonly string[]): Promise<number>
}

// A bench with a fake process runner, a throwaway git checkout and its own suite and record
// directories. `onRun` can fail or change a run; by default every run exits 0 after 100 ms.
async function setup(
  t: Parameters<typeof scratch>[0],
  options?: {
    readonly dirty?: boolean
    readonly repo?: boolean
    readonly tuning?: BenchTuning | undefined
    /** Reads that differ from one call to the next (the check, then the record's own). */
    readonly readTuning?: () => BenchTuning | undefined
    /** The kill-check's corpus. Default: a fake one where everything works (`fakeCorpusHost`). */
    readonly corpus?: (dir: string) => CorpusHost
    readonly onRun?: (
      index: number,
      paths: { readonly dir: string; readonly out: string },
      request: ExecRequest,
    ) => Promise<Partial<ExecOutcome>>
  },
): Promise<Setup> {
  const dir = await scratch(t, 'bench-cli-')
  const repoRoot = join(dir, 'repo')
  if (options?.repo === false) await mkdir(repoRoot)
  else await makeRepo(repoRoot, { dirty: options?.dirty === true })

  const out = join(dir, 'records', 'run.json')
  const calls: ExecRequest[] = []
  const floorCalls: ExecRequest[] = []
  const clockReadsAtRun: number[] = []
  let clockReads = 0
  const deps: CliDeps = {
    ...(options?.readTuning === undefined
      ? options !== undefined && 'tuning' in options
        ? { readTuning: () => options.tuning }
        : {}
      : { readTuning: options.readTuning }),
    paths: { repoRoot, suitesRoot: join(dir, 'suites'), resultsDir: join(dir, 'results') },
    corpus: options?.corpus?.(dir) ?? fakeCorpusHost(dir),
    now: () => new Date(START + 1000 * clockReads++),
    exec: async (request) => {
      // The floor pass is untimed and runs after a corpus suite's timed runs: not one of them.
      const floor = await floorExec(request, floorCalls)
      if (floor !== undefined) return floor
      const index = calls.length
      calls.push(request)
      clockReadsAtRun.push(clockReads)
      return {
        exitCode: 0,
        wallMs: 100 + index,
        ...(await options?.onRun?.(index, { dir, out }, request)),
      }
    },
  }
  const stdout: string[] = []
  const stderr: string[] = []
  const io = { out: (text: string) => stdout.push(text), err: (text: string) => stderr.push(text) }
  return {
    dir,
    out,
    calls,
    floorCalls,
    stdout,
    stderr,
    clockReadsAtRun,
    deps,
    run: (argv) => runCli(argv, io, deps),
  }
}

const SHORT = ['--warm', '2', '--cold', '1']

function runArgs(out: string, ...rest: readonly string[]): string[] {
  return ['run', 'app-1', '--runner', 'jest', '--out', out, ...rest]
}

async function readRecord(path: string): Promise<BenchRecord> {
  return JSON.parse(await readFile(path, 'utf8')) as BenchRecord
}

async function exists(path: string): Promise<boolean> {
  try {
    await readFile(path)
    return true
  } catch {
    return false
  }
}

test('a git failure stops the run before any subject starts', async (t) => {
  const bench = await setup(t, { repo: false })
  assert.equal(await bench.run(runArgs(bench.out, ...SHORT)), 1)
  assert.match(bench.stderr.join('\n'), /BENCH_GIT_UNAVAILABLE/)
  assert.equal(bench.calls.length, 0, 'no run may start when the commit cannot be read')
  assert.equal(await exists(bench.out), false)
})

test('an --out that already exists is refused before any run, and the file is untouched', async (t) => {
  const bench = await setup(t)
  await mkdir(join(bench.dir, 'records'))
  await writeFile(bench.out, 'precious')
  assert.equal(await bench.run(runArgs(bench.out, ...SHORT)), 1)
  assert.match(bench.stderr.join('\n'), /BENCH_OUT_INVALID: .*already exists/)
  assert.equal(bench.calls.length, 0, 'the existing record must be refused before the runs')
  assert.equal(await readFile(bench.out, 'utf8'), 'precious')
})

test('an --out that is a directory, or sits under a file, is refused before any run', async (t) => {
  const bench = await setup(t)
  await mkdir(join(bench.dir, 'a-directory'))
  await writeFile(join(bench.dir, 'a-file'), 'x')
  for (const out of [join(bench.dir, 'a-directory'), join(bench.dir, 'a-file', 'run.json')]) {
    bench.stderr.length = 0
    assert.equal(await bench.run(runArgs(out, ...SHORT)), 1, out)
    assert.match(bench.stderr.join('\n'), /BENCH_OUT_INVALID/, out)
  }
  assert.equal(bench.calls.length, 0)
})

test('the default record path is never reused: a second run in the same second is refused', async (t) => {
  const bench = await setup(t)
  const fixedClock: CliDeps = { ...bench.deps, now: () => new Date(START) }
  const io = { out: () => {}, err: (text: string) => bench.stderr.push(text) }
  const argv = ['run', 'app-1', '--runner', 'jest', ...SHORT]
  assert.equal(await runCli(argv, io, fixedClock), 0)
  const calls = bench.calls.length
  assert.equal(await runCli(argv, io, fixedClock), 1)
  assert.match(bench.stderr.join('\n'), /BENCH_OUT_INVALID/)
  assert.equal(bench.calls.length, calls, 'the refused run must not start')
  assert.equal((await readdir(join(bench.dir, 'results'))).length, 1)
})

test('a run that cannot be spawned is kept as a failed run and the record is still written', async (t) => {
  const bench = await setup(t, {
    onRun: async (index) => {
      // calls: 0 warm-up, 1-2 warm, 3 cold
      if (index === 2) throw new BenchError('BENCH_EXEC_FAILED', 'could not run jest')
      return {}
    },
  })
  assert.equal(await bench.run(runArgs(bench.out, ...SHORT)), 1)
  const record = await readRecord(bench.out)
  const [warm, cold] = record.results
  assert.ok(warm && cold)
  assert.equal(warm.ok, false)
  assert.equal(warm.wall.runs, 2, 'the failed run is a sample, not a gap')
  assert.equal(cold.ok, true)
  assert.match(bench.stdout.join('\n'), /jest warm had a failing run/)
})

test('the summary is printed, and the record kept in a temp file and on stderr, when it cannot be moved into place', async (t) => {
  const bench = await setup(t, {
    // Another process creates the record while the runs are going.
    onRun: async (index, { out }) => {
      if (index === 3) await writeFile(out, 'intruder')
      return {}
    },
  })
  await mkdir(join(bench.dir, 'records'))
  assert.equal(await bench.run(runArgs(bench.out, ...SHORT)), 1)
  const stderr = bench.stderr.join('\n')
  assert.match(stderr, /BENCH_OUT_WRITE_FAILED/)
  assert.equal(await readFile(bench.out, 'utf8'), 'intruder', 'a record is never overwritten')
  assert.match(bench.stdout.join('\n'), /\[local\] .*median ms/)
  const kept = (await readdir(join(bench.dir, 'records'))).filter((name) => name.endsWith('.tmp'))
  assert.equal(kept.length, 1)
  assert.ok(stderr.includes(join(bench.dir, 'records', kept[0] ?? '')))
  const keptRecord = await readRecord(join(bench.dir, 'records', kept[0] ?? ''))
  assert.equal(keptRecord.schemaVersion, 1)
  const printed = bench.stderr.find((line) => line.startsWith('{'))
  assert.equal((JSON.parse(printed ?? 'null') as BenchRecord).schemaVersion, 1)
})

test('desktop and pinned refuse a dirty tree before any run starts', async (t) => {
  const bench = await setup(t, { dirty: true })
  for (const label of ['desktop', 'pinned']) {
    bench.stderr.length = 0
    assert.equal(
      await bench.run(runArgs(bench.out, '--label', label, '--warm', '10', '--cold', '5')),
      1,
      label,
    )
    assert.match(bench.stderr.join('\n'), /BENCH_DIRTY_TREE/, label)
  }
  assert.equal(bench.calls.length, 0, 'no run may start on a dirty tree')
  assert.equal(await exists(bench.out), false)
})

test('a clean tree is recorded as clean, and a local run on a dirty one is recorded and shown as dirty', async (t) => {
  const clean = await setup(t)
  assert.equal(
    await clean.run(runArgs(clean.out, '--label', 'desktop', '--warm', '10', '--cold', '5')),
    0,
  )
  assert.equal((await readRecord(clean.out)).ref.dirty, false)
  assert.match(clean.stdout.join('\n'), /\[desktop\] commit [0-9a-f]{7} \(clean\)/)

  const dirty = await setup(t, { dirty: true })
  assert.equal(await dirty.run(runArgs(dirty.out, ...SHORT)), 0)
  assert.equal((await readRecord(dirty.out)).ref.dirty, true)
  assert.match(dirty.stdout.join('\n'), /\[local\] commit [0-9a-f]{7} \(dirty: /)
})

test('the run ref is read once, before the first run', async (t) => {
  const bench = await setup(t)
  assert.equal(await bench.run(runArgs(bench.out, ...SHORT)), 0)
  assert.ok(bench.clockReadsAtRun.length > 0)
  assert.ok(
    bench.clockReadsAtRun.every((reads) => reads === 1),
    `clock reads seen by each run: ${bench.clockReadsAtRun.join()}`,
  )
  assert.equal((await readRecord(bench.out)).ref.date, new Date(START).toISOString())
})

test('a local run below the protocol says so in the summary, and a full one does not', async (t) => {
  const short = await setup(t)
  assert.equal(await short.run(runArgs(short.out, ...SHORT)), 0)
  assert.match(
    short.stdout.join('\n'),
    /\[local\] WARNING: fewer runs than the R5 protocol \(10 warm, 5 cold\)/,
  )
  const full = await setup(t)
  assert.equal(await full.run(runArgs(full.out, '--warm', '10', '--cold', '5')), 0)
  assert.doesNotMatch(full.stdout.join('\n'), /fewer runs than the R5 protocol/)
})

test('--timeout reaches every run', async (t) => {
  const bench = await setup(t)
  assert.equal(await bench.run(runArgs(bench.out, '--timeout', '7', ...SHORT)), 0)
  assert.ok(bench.calls.length > 0)
  assert.ok(bench.calls.every((call) => call.timeoutMs === 7 * 60_000))
})

test('run takes provino: its subject is provino:jest at registry, with its results cache kept', async (t) => {
  const bench = await setup(t)
  assert.equal(
    await bench.run([
      'run',
      'app-1',
      '--runner',
      'jest',
      '--runner',
      'provino',
      '--out',
      bench.out,
      ...SHORT,
    ]),
    0,
  )
  const record = await readRecord(bench.out)
  assertBenchRecord(record)
  const provino = record.results.filter((entry) => entry.subject.runner === 'provino:jest')
  assert.equal(provino.length, 2)
  assert.ok(provino.every((entry) => entry.subject.isolation === 'registry'))
  assert.ok(
    bench.calls.every((call) => !call.argv.includes('--no-cache')),
    'a timed run keeps the results cache',
  )
  assert.match(bench.stdout.join('\n'), /app-1 provino:jest \(registry\)\/jest warm: median ratio/)
})

// ---- kill-check ----

const isProvino = (call: ExecRequest): boolean =>
  call.argv.some((arg) => arg.endsWith('provino/src/cli.ts') || arg.endsWith('provino/dist/cli.js'))
const configOf = (call: ExecRequest): string | undefined =>
  call.argv[call.argv.indexOf('--config') + 1]

// Walls by subject: Jest 1000 ms, Provino registry 200, none 150.
const bySubject = async (_index: number, _paths: unknown, request: ExecRequest) => ({
  wallMs: !isProvino(request) ? 1000 : configOf(request) === 'provino.none.config.mjs' ? 150 : 200,
})
const fixedWall = async () => ({ wallMs: 100 })
// Provino at 120 ms against Jest's 100: over the limit of no slower than Jest.
const slowerWall = async (_index: number, _paths: unknown, request: ExecRequest) => ({
  wallMs: isProvino(request) ? 120 : 100,
})

function withParity(bench: Setup, read: (suite: string) => Promise<StatusParity>): string[] {
  const reads: string[] = []
  ;(bench.deps as { readParity?: CliDeps['readParity'] }).readParity = async (suite) => {
    reads.push(suite.name)
    return read(suite.name)
  }
  return reads
}

test('kill-check --dry-run runs Jest for every subject, reads no parity, and is NO-GO at ratio 1.000, whatever the ratios', async (t) => {
  const bench = await setup(t, { onRun: fixedWall })
  const reads = withParity(bench, async () => parityOf(1, 1))
  assert.equal(await bench.run(['kill-check', '--dry-run', '--out', bench.out]), 1)
  const stdout = bench.stdout.join('\n')
  assert.match(stdout, /VERDICT: NO-GO, PROVISIONAL \(local\), DRY RUN/)
  assert.match(stdout, /NO-GO: dry run: Jest stood in for Provino/)
  assert.match(stdout, /1\.000/)
  assert.doesNotMatch(stdout, /PENDING/)
  assert.match(stdout, /PROVISIONAL \(local\)/)
  assert.match(stdout, /DRY RUN/)
  // app-500: 4 subjects (Jest, then realm, registry and none stand-ins); mock-heavy-500: 2 (Jest,
  // realm stand-in); each corpus suite: 2 (its own Jest, then a realm stand-in); each 1 warm-up +
  // 10 warm + 5 cold.
  assert.equal(bench.calls.length, ALL_CALLS)
  assert.ok(
    bench.calls.every((call) => !isProvino(call)),
    'every argv is Jest',
  )
  assert.ok(
    bench.calls.slice(0, SYNTHETIC_CALLS).every((call) => configOf(call) === 'jest.config.json'),
  )
  assert.ok(
    bench.calls
      .slice(SYNTHETIC_CALLS)
      .every((call) => call.argv.some((arg) => arg.endsWith('jest/bin/jest.js'))),
  )
  assert.deepEqual(reads, [], 'a dry run reads no parity')
  const record = await readRecord(bench.out)
  assertBenchRecord(record)
  assert.deepEqual([...new Set(record.results.map((entry) => entry.subject.runner))].sort(), [
    'jest',
    'jest-as-provino',
  ])
  assert.deepEqual([...new Set(record.results.map((entry) => entry.subject.isolation))].sort(), [
    'none',
    'realm',
    'registry',
    'runner-default',
  ])
})

test("kill-check stores each corpus suite's floor in the record, and prints it as information", async (t) => {
  const bench = await setup(t, { onRun: bySubject })
  withParity(bench, async () => parityOf(4000, 4000))
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 0)
  // Two untimed in-band runs for each of the five corpus suites, none of them a timed run.
  assert.equal(bench.floorCalls.length, 10)
  assert.equal(bench.calls.length, ALL_CALLS)
  const record = await readRecord(bench.out)
  assertBenchRecord(record)
  assert.deepEqual(
    record.floors?.map((floor) => floor.benchId),
    ['jest-extended', 'react-hook-form', 'mobx', 'swr', 'styled-components'],
  )
  assert.deepEqual(
    record.floors?.[0]?.readings.map((reading) => [reading.runner, reading.ok, reading.floorMs]),
    [
      ['jest', true, 10],
      ['provino:jest', true, 12],
    ],
  )
  assert.equal(record.schemaVersion, 1)
  const stdout = bench.stdout.join('\n')
  assert.match(
    stdout,
    /\[local\] swr floor: 10 ms, the smaller of jest 10 ms and provino:jest 12 ms \(the tests' own real timers and child processes, in band; longest file src\/slow\.test\.ts 10 ms; all files [\d.]+ s over \d+ slots\); warm 0\.010 of Jest's CI upper bound 1000 ms; cold 0\.010 of 1000 ms; information only, no bar moves/,
  )
  // The synthetic suites have no floor pass.
  assert.doesNotMatch(stdout, /app-500 floor/)
})

test('kill-check names its default record for a dry run apart from a real one', async (t) => {
  const bench = await setup(t, { onRun: fixedWall })
  assert.equal(await bench.run(['kill-check', '--dry-run']), 1)
  const names = await readdir(join(bench.dir, 'results'))
  assert.equal(names.length, 1)
  assert.match(names[0] ?? '', /-kill-check-dry-run-[0-9a-f]{7}\.json$/)
})

test('kill-check measures Provino at realm, and at registry and none for isolation, against Jest and is a provisional GO when it is fast enough', async (t) => {
  const bench = await setup(t, { onRun: bySubject })
  const reads = withParity(bench, async () => parityOf(4000, 4000))
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 0)
  const stdout = bench.stdout.join('\n')
  assert.match(stdout, speedRow('app-500', '100.0% (4000/4000)', '0.200', '0.200'))
  assert.match(stdout, /isolation app-500 registry\/none warm: median ratio 1\.333/)
  assert.match(stdout, speedRow('mock-heavy-500', '100.0% (4000/4000)', '0.200', '0.200'))
  assert.match(stdout, speedRow('swr', '100.0% (100/100)', '0.200', '0.200'))
  assert.match(stdout, /VERDICT: GO, PROVISIONAL \(local\)/)
  assert.match(
    stdout,
    /all 7 suites measured, but the verdict is provisional unless the record is pinned\. A release GO is decided outside this tool/,
  )
  assert.match(stdout, /app-500 provino:jest \(none\)\/jest cold: median ratio 0\.150/)
  assert.deepEqual(reads, ['app-500', 'mock-heavy-500'])
  assert.equal(bench.calls.length, ALL_CALLS)

  const record = await readRecord(bench.out)
  assertBenchRecord(record)
  const subjects = new Set(
    record.results.map(
      (entry) => `${entry.benchId} ${entry.subject.runner}/${entry.subject.isolation}`,
    ),
  )
  assert.deepEqual([...subjects].sort(), [
    'app-500 jest/runner-default',
    'app-500 provino:jest/none',
    'app-500 provino:jest/realm',
    'app-500 provino:jest/registry',
    'jest-extended jest/runner-default',
    'jest-extended provino:jest/realm',
    'mobx jest/runner-default',
    'mobx provino:jest/realm',
    'mock-heavy-500 jest/runner-default',
    'mock-heavy-500 provino:jest/realm',
    'react-hook-form jest/runner-default',
    'react-hook-form provino:jest/realm',
    'styled-components jest/runner-default',
    'styled-components provino:jest/realm',
    'swr jest/runner-default',
    'swr provino:jest/realm',
  ])
  assert.equal(record.results.length, 32)

  const provino = bench.calls.filter(isProvino)
  assert.equal(provino.length, 64 + 5 * 16)
  assert.ok(
    provino.every((call) => !call.argv.includes('--no-cache')),
    'the results cache is kept (D19)',
  )
  assert.equal(provino.filter((call) => configOf(call) === 'provino.realm.config.mjs').length, 32)
  assert.equal(provino.filter((call) => configOf(call) === 'provino.config.mjs').length, 16)
  assert.equal(provino.filter((call) => configOf(call) === 'provino.none.config.mjs').length, 16)
})

test('a suite that throws keeps no result and fails its checks; the other suite keeps its runs', async (t) => {
  const bench = await setup(t, { onRun: bySubject })
  const reads = withParity(bench, async () => parityOf(4000, 4000))
  // mock-heavy-500's directory is a file, so writing the suite throws before its runs.
  await mkdir(join(bench.dir, 'suites'), { recursive: true })
  await writeFile(join(bench.dir, 'suites', 'mock-heavy-500'), 'not a directory')
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 1)
  assert.match(
    bench.stderr.join('\n'),
    /\[local\] mock-heavy-500 FAILED before its runs were recorded: .*Its checks fail with no result/,
  )
  const stdout = bench.stdout.join('\n')
  assert.match(stdout, /NO-GO: mock-heavy-500 warm: no /)
  assert.match(stdout, /NO-GO: mock-heavy-500 parity: no parity was read/)
  assert.match(stdout, /VERDICT: NO-GO, PROVISIONAL \(local\)/)
  assert.deepEqual(reads, ['app-500'])
  assert.equal(
    bench.calls.length,
    APP_500_CALLS + 5 * CORPUS_CALLS,
    "app-500's and the corpus suites' runs all happen",
  )
  const record = await readRecord(bench.out)
  assertBenchRecord(record)
  assert.deepEqual(
    [...new Set(record.results.map((entry) => entry.benchId))],
    ['app-500', 'jest-extended', 'react-hook-form', 'mobx', 'swr', 'styled-components'],
  )
  assert.equal(record.results.length, 28)
})

test('kill-check keeps measuring when parity is low, and says NO-GO', async (t) => {
  const bench = await setup(t, { onRun: bySubject })
  withParity(bench, async () => parityOf(3000, 4000))
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 1)
  const stdout = bench.stdout.join('\n')
  assert.match(stdout, /NO-GO: app-500 parity: 3000\/4000/)
  assert.match(stdout, /VERDICT: NO-GO, PROVISIONAL \(local\)/)
  assert.equal(bench.calls.length, ALL_CALLS, 'every timed run still happens')
  assert.equal((await readRecord(bench.out)).results.length, 32)
})

test('a parity read that cannot compare, or throws, fails the gate closed', async (t) => {
  const unreadable = await setup(t, { onRun: bySubject })
  withParity(unreadable, async () =>
    parityOf(0, 0, { ok: false, unavailable: 'provino wrote no valid report' }),
  )
  assert.equal(await unreadable.run(['kill-check', '--out', unreadable.out]), 1)
  assert.match(
    unreadable.stdout.join('\n'),
    /NO-GO: app-500 parity: could not compare: provino wrote no valid report/,
  )
  assert.equal(unreadable.calls.length, ALL_CALLS)

  const thrown = await setup(t, { onRun: bySubject })
  withParity(thrown, async () => {
    throw new BenchError('BENCH_EXEC_FAILED', 'could not run jest')
  })
  assert.equal(await thrown.run(['kill-check', '--out', thrown.out]), 1)
  assert.match(
    thrown.stdout.join('\n'),
    /NO-GO: app-500 parity: could not compare: BENCH_EXEC_FAILED/,
  )
  assert.equal(thrown.calls.length, ALL_CALLS)
})

test('kill-check is NO-GO when Provino is slower than Jest, and exits 1', async (t) => {
  const bench = await setup(t, { onRun: slowerWall })
  withParity(bench, async () => parityOf(4000, 4000))
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 1)
  assert.match(bench.stdout.join('\n'), /NO-GO: app-500 warm/)
})

test('kill-check refuses a dirty desktop tree, and an existing --out, before any run or parity read', async (t) => {
  const dirty = await setup(t, { dirty: true })
  const reads = withParity(dirty, async () => parityOf(1, 1))
  assert.equal(await dirty.run(['kill-check', '--label', 'desktop', '--out', dirty.out]), 1)
  assert.match(dirty.stderr.join('\n'), /BENCH_DIRTY_TREE/)
  assert.equal(dirty.calls.length, 0)
  assert.deepEqual(reads, [])

  const existing = await setup(t)
  const existingReads = withParity(existing, async () => parityOf(1, 1))
  await mkdir(join(existing.dir, 'records'))
  await writeFile(existing.out, 'precious')
  assert.equal(await existing.run(['kill-check', '--out', existing.out]), 1)
  assert.match(existing.stderr.join('\n'), /BENCH_OUT_INVALID: .*already exists/)
  assert.equal(existing.calls.length, 0)
  assert.deepEqual(existingReads, [])
  assert.equal(await readFile(existing.out, 'utf8'), 'precious')
})

test('kill-check on a usage error exits 2 before any run', async (t) => {
  const bench = await setup(t)
  assert.equal(await bench.run(['kill-check', '--dry-run', '--label', 'desktop']), 2)
  assert.equal(await bench.run(['kill-check', 'app-500']), 2)
  assert.equal(bench.calls.length, 0)
})

test('kill-check saves the record before printing, so a failing summary loses no run', async (t) => {
  // A zero wall time makes the summary's ratio throw (a zero denominator).
  const bench = await setup(t, { onRun: async () => ({ wallMs: 0 }) })
  withParity(bench, async () => parityOf(1, 1))
  assert.equal(await bench.run(['kill-check', '--dry-run', '--out', bench.out]), 1)
  assert.match(bench.stderr.join('\n'), /provino-bench: BENCH_/)
  assertBenchRecord(await readRecord(bench.out))
})

test('kill-check that cannot place its record still prints the verdict, then dumps the JSON and fails', async (t) => {
  const bench = await setup(t, {
    onRun: async (index, { out }) => {
      if (index === 3) await writeFile(out, 'intruder')
      return { wallMs: 100 }
    },
  })
  await mkdir(join(bench.dir, 'records'))
  withParity(bench, async () => parityOf(1, 1))
  assert.equal(await bench.run(['kill-check', '--dry-run', '--out', bench.out]), 1)
  const stderr = bench.stderr.join('\n')
  assert.match(stderr, /BENCH_OUT_WRITE_FAILED/)
  assert.match(bench.stdout.join('\n'), /VERDICT: NO-GO/)
  assert.ok(!bench.stdout.some((line) => line.includes('] wrote ')), 'nothing was written')
  const printed = bench.stderr.find((line) => line.startsWith('{'))
  assert.equal((JSON.parse(printed ?? 'null') as BenchRecord).schemaVersion, 1)
})

test('the wrote line comes after the summary and the verdict', async (t) => {
  const bench = await setup(t, { onRun: bySubject })
  withParity(bench, async () => parityOf(4000, 4000))
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 0)
  assert.match(bench.stdout.at(-1) ?? '', /^\[local\] wrote /)
  assert.ok(bench.stdout.findIndex((line) => line.includes('VERDICT')) < bench.stdout.length - 1)
})

test('run saves the record before printing the summary', async (t) => {
  const bench = await setup(t, { onRun: async () => ({ wallMs: 0 }) })
  const code = await bench.run(['run', 'app-1', '--runner', 'jest', '--out', bench.out, ...SHORT])
  assert.ok(code === 0 || code === 1)
  assertBenchRecord(await readRecord(bench.out))
  assert.match(bench.stdout.at(-1) ?? '', /^\[local\] wrote /)
})

test('a parity read that throws a plain Error fails the gate closed with its message', async (t) => {
  const bench = await setup(t, { onRun: bySubject })
  withParity(bench, async () => {
    throw new Error('ENOENT: no such file, open report.json')
  })
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 1)
  assert.match(
    bench.stdout.join('\n'),
    /NO-GO: app-500 parity: could not compare: .*ENOENT: no such file/,
  )
  assert.equal(bench.calls.length, ALL_CALLS, 'every timed run still happens')
  assertBenchRecord(await readRecord(bench.out))
})

test('kill-check times every corpus suite against its own Jest, and records each Jest and the packed candidate', async (t) => {
  let corpus: ReturnType<typeof fakeCorpusHost> | undefined
  const bench = await setup(t, {
    onRun: bySubject,
    corpus: (dir) => {
      corpus = fakeCorpusHost(dir)
      return corpus
    },
  })
  withParity(bench, async () => parityOf(4000, 4000))
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 0)
  // One probe and one candidate for the command; per suite one read, then one held tree.
  assert.deepEqual(corpus?.events.slice(0, 7), [
    'probe',
    'candidate',
    'read jest-extended',
    'hold jest-extended',
    'projects jest-extended',
    'release jest-extended',
    'read react-hook-form',
  ])
  assert.equal(corpus?.events.filter((event) => event === 'probe').length, 1)
  assert.equal(corpus?.events.filter((event) => event.startsWith('hold ')).length, 5)
  const record = await readRecord(bench.out)
  assertBenchRecord(record)
  assert.equal(record.machine.runners['jest@swr'], '30.2.0')
  assert.equal(record.machine.runners['provino-packed'], '0.1.0-rc.9')
  assert.equal(record.machine.runners['provino-packed-key'], 'k1')
  const swr = record.results.filter((entry) => entry.benchId === 'swr')
  assert.deepEqual(
    swr.map((entry) => [
      entry.subject.runner,
      entry.subject.version,
      entry.subject.isolation,
      entry.cache,
    ]),
    [
      ['jest', '30.2.0', 'runner-default', 'warm'],
      ['jest', '30.2.0', 'runner-default', 'cold'],
      ['provino:jest', '0.1.0-rc.9', 'realm', 'warm'],
      ['provino:jest', '0.1.0-rc.9', 'realm', 'cold'],
    ],
  )
  assert.match(swr[2]?.subject.command ?? '', /provino\/dist\/cli\.js jest --ci\)$/)
  assert.ok(
    bench.calls.slice(SYNTHETIC_CALLS).every((call) => call.envOnly === true),
    "a corpus run gets the sandbox's environment and nothing of the bench's",
  )
})

test('a corpus suite that fails is reported alone: its checks fail, every other suite keeps its runs', async (t) => {
  const bench = await setup(t, {
    onRun: bySubject,
    corpus: (dir) =>
      fakeCorpusHost(dir, {
        hold: (name) => {
          if (name === 'mobx') throw new Error('mobx: prepare "rollup" exited 1')
        },
      }),
  })
  withParity(bench, async () => parityOf(4000, 4000))
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 1)
  assert.match(
    bench.stderr.join('\n'),
    /\[local\] mobx FAILED before its runs were recorded: mobx: prepare "rollup" exited 1/,
  )
  const stdout = bench.stdout.join('\n')
  assert.match(stdout, /NO-GO: mobx warm: no Provino realm result/)
  assert.doesNotMatch(stdout, /NO-GO: (swr|app-500)/)
  const record = await readRecord(bench.out)
  assert.equal(record.results.length, 28)
  assert.ok(!record.results.some((entry) => entry.benchId === 'mobx'))
})

test('the packed candidate is recorded once for the command, even when every corpus suite fails after its read', async (t) => {
  const bench = await setup(t, {
    onRun: bySubject,
    corpus: (dir) =>
      fakeCorpusHost(dir, {
        hold: (name) => {
          throw new Error(`${name}: prepare exited 1`)
        },
      }),
  })
  withParity(bench, async () => parityOf(4000, 4000))
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 1)
  // Each suite's parity read was stored before its tree failed, so the build it read must be named.
  assert.match(bench.stderr.join('\n'), /\] swr PASS status parity \(provino\)/)
  const record = await readRecord(bench.out)
  assert.equal(record.machine.runners['provino-packed'], '0.1.0-rc.9')
  assert.equal(record.machine.runners['provino-packed-key'], 'k1')
  assert.equal(record.machine.runners['jest@swr'], undefined, 'no suite timed its Jest')
})

test('a sandbox probe that fails fails every corpus suite, never a synthetic one', async (t) => {
  const bench = await setup(t, {
    onRun: bySubject,
    corpus: (dir) =>
      fakeCorpusHost(dir, {
        probe: async () => {
          throw new Error('HARNESS_CORPUS_SANDBOX_LEAK: tcp reached the network')
        },
      }),
  })
  withParity(bench, async () => parityOf(4000, 4000))
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 1)
  const stderr = bench.stderr.join('\n')
  for (const name of ['jest-extended', 'react-hook-form', 'mobx', 'swr', 'styled-components']) {
    assert.match(
      stderr,
      new RegExp(`\\] ${name} FAILED before its runs were recorded: .*tcp reached`),
    )
    assert.match(bench.stdout.join('\n'), new RegExp(`NO-GO: ${name} parity: no parity was read`))
  }
  assert.equal(bench.calls.length, SYNTHETIC_CALLS)
  const record = await readRecord(bench.out)
  assert.deepEqual(
    [...new Set(record.results.map((entry) => entry.benchId))],
    ['app-500', 'mock-heavy-500'],
  )
})

test('a corpus read below 90% or one that compared nothing fails parity, and the runs still happen', async (t) => {
  const bench = await setup(t, {
    onRun: bySubject,
    corpus: (dir) =>
      fakeCorpusHost(dir, {
        read: async (name) =>
          name === 'swr'
            ? fakeReport(80, 100)
            : name === 'mobx'
              ? fakeReport(0, 0, 50)
              : fakeReport(9, 10),
      }),
  })
  withParity(bench, async () => parityOf(4000, 4000))
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 1)
  const stdout = bench.stdout.join('\n')
  assert.match(stdout, /NO-GO: swr parity: 80\/100 tests have Jest's status \(80\.0%\), below 90%/)
  assert.match(stdout, /NO-GO: mobx parity: Jest reported no tests to compare/)
  assert.doesNotMatch(stdout, /NO-GO: jest-extended parity/)
  assert.match(
    bench.stderr.join('\n'),
    /\] swr FAIL status parity \(provino\): 80\/100 compared tests/,
  )
  assert.equal(bench.calls.length, ALL_CALLS)
})

// The corpus suite a timed call runs in: its held tree is `<dir>/corpus/<suite>/runs/<suite>/tree`.
const corpusSuiteOf = (request: ExecRequest): string | undefined =>
  /\/corpus\/([^/]+)\/runs\//.exec(request.cwd)?.[1]

// styled-components' stored candidate run: exit 1 with the one declared failure of 100 tests.
const STYLED_STORED = { exitCode: 1, tests: { total: 100, failed: 1 } }
const styledCorpus = (dir: string) =>
  fakeCorpusHost(dir, {
    candidateExit: (name) => (name === 'styled-components' ? 1 : 0),
    candidateTests: (name) =>
      name === 'styled-components' ? STYLED_STORED.tests : { total: 100, failed: 0 },
  })
const DECLARED_SUMMARY = 'FAIL the one declared test\nTests:       1 failed, 99 passed, 100 total'

test("a corpus suite's Provino runs count when they exit 0, or exit as this build's stored candidate run did with its test counts", async (t) => {
  const bench = await setup(t, {
    onRun: async (index, paths, request) => {
      const own = await bySubject(index, paths, request)
      if (!isProvino(request) || corpusSuiteOf(request) !== 'styled-components') return own
      const seen = bench.calls.filter(
        (call) => isProvino(call) && corpusSuiteOf(call) === 'styled-components',
      ).length
      // Run 5 passes outright: a stored run that caught a flaky failure never voids a run that passes.
      return seen === 5
        ? { ...own, exitCode: 0 }
        : {
            ...own,
            exitCode: 1,
            outputTail: `\x1b[1mTests:\x1b[22m colour first\n${DECLARED_SUMMARY}`,
          }
    },
    corpus: styledCorpus,
  })
  withParity(bench, async () => parityOf(4000, 4000))
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 0)
  const stdout = bench.stdout.join('\n')
  assert.match(
    stdout,
    /styled-components +100\.0% \(100\/100\) +0\.200 \(0\.200-0\.200\) +<=1\.00 pass +0\.50: met +0\.200 \(0\.200-0\.200\) +reported +0\.80: met/,
  )
  const record = await readRecord(bench.out)
  const styled = record.results.filter((entry) => entry.benchId === 'styled-components')
  assert.deepEqual(
    styled.map((entry) => entry.ok),
    [true, true, true, true],
  )
  // What the runs were held to is on Provino's results, typed, and never a runner version.
  const provino = styled.filter((entry) => entry.subject.runner === 'provino:jest')
  assert.deepEqual(
    provino.map((entry) => entry.expectedExit),
    [STYLED_STORED, STYLED_STORED],
  )
  assert.equal(styled.find((entry) => entry.subject.runner === 'jest')?.expectedExit, undefined)
  assert.deepEqual(
    Object.keys(record.machine.runners).filter((key) => key.startsWith('provino-exit')),
    [],
  )
  const stderr = bench.stderr.join('\n')
  assert.match(
    stderr,
    /\] styled-components provino jest's timed runs count when they exit 0, or exit 1 with 1 failed of 100 tests as this build's stored candidate run did/,
  )
  assert.match(
    stderr,
    /\] swr this build's stored candidate run exited 0, so provino jest's timed runs must exit 0/,
  )
  assert.match(
    stdout,
    /styled-components provino:jest \(realm\) warm: a run passed by exiting 0, or exiting 1 with 1 failed of 100 tests as the stored run of its build did/,
  )
  // A run that passed keeps no output file.
  assert.doesNotMatch(stderr, /output tail/)
  assert.deepEqual(await readdir(join(bench.dir, 'records')), ['run.json'])
})

test('a timed run that exits as the stored run did but dies before its summary, or reports other counts, voids a corpus suite, and its output tail is kept beside the record', async (t) => {
  const bench = await setup(t, {
    onRun: async (index, paths, request) => {
      const suite = corpusSuiteOf(request)
      const own = await bySubject(index, paths, request)
      if (!isProvino(request)) return own
      if (suite === 'styled-components') {
        const seen = bench.calls.filter(
          (call) => isProvino(call) && corpusSuiteOf(call) === 'styled-components',
        ).length
        // Its 2nd warm run dies at startup with exit 1 and no summary (a refused flag); its 2nd
        // cold run exits 1 with a second failing test.
        if (seen === 3) return { ...own, exitCode: 1, outputTail: `run ${seen}\nTypeError: boom` }
        if (seen === 13) {
          return { ...own, exitCode: 1, outputTail: 'Tests:       2 failed, 98 passed, 100 total' }
        }
        return { ...own, exitCode: 1, outputTail: DECLARED_SUMMARY }
      }
      if (suite === 'swr') {
        const seen = bench.calls.filter(
          (call) => isProvino(call) && corpusSuiteOf(call) === 'swr',
        ).length
        return { ...own, exitCode: seen === 14 ? 1 : 0, outputTail: `swr run ${seen}` }
      }
      return own
    },
    corpus: styledCorpus,
  })
  withParity(bench, async () => parityOf(4000, 4000))
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 1)
  const record = await readRecord(bench.out)
  const okOf = (suite: string) =>
    record.results
      .filter((entry) => entry.benchId === suite && entry.subject.runner === 'provino:jest')
      .map((entry) => `${entry.cache} ${entry.ok}`)
  // Call 3 of styled-components' Provino is its 2nd warm run, call 13 its 2nd cold run; call 14 of
  // swr's its 3rd cold run.
  assert.deepEqual(okOf('styled-components'), ['warm false', 'cold false'])
  assert.deepEqual(okOf('swr'), ['warm true', 'cold false'])
  const stderr = bench.stderr.join('\n')
  const styledLog = join(
    bench.dir,
    'records',
    'run.styled-components.provino-jest-realm.warm-2.log',
  )
  assert.match(
    stderr,
    new RegExp(
      `styled-components provino:jest \\(realm\\) warm 2/10: \\d+ ms, exit 1 \\(expected exit 0, or 1 with 1 failed of 100 tests; output tail: ${styledLog.replaceAll('.', '\\.')}\\)`,
    ),
  )
  assert.equal(await readFile(styledLog, 'utf8'), 'run 3\nTypeError: boom\n')
  const swrLog = join(bench.dir, 'records', 'run.swr.provino-jest-realm.cold-3.log')
  assert.match(stderr, /swr provino:jest \(realm\) cold 3\/5: \d+ ms, exit 1 \(output tail: /)
  assert.equal(await readFile(swrLog, 'utf8'), 'swr run 14\n')
  // Only the three failed runs left a file.
  assert.deepEqual((await readdir(join(bench.dir, 'records'))).toSorted(), [
    'run.json',
    'run.styled-components.provino-jest-realm.cold-2.log',
    'run.styled-components.provino-jest-realm.warm-2.log',
    'run.swr.provino-jest-realm.cold-3.log',
  ])
})

// swr's Provino runs in order: the warm-up, 10 warm runs, then 5 cold runs (calls 12 to 16).
const swrProvinoCalls = (bench: Setup): number =>
  bench.calls.filter((call) => isProvino(call) && corpusSuiteOf(call) === 'swr').length

test('a suite slower than Jest only cold is still a provisional GO, exit 0, and the verdict says how many are', async (t) => {
  const bench = await setup(t, {
    onRun: async (index, paths, request) => {
      const own = await bySubject(index, paths, request)
      const cold =
        isProvino(request) && corpusSuiteOf(request) === 'swr' && swrProvinoCalls(bench) >= 12
      return cold ? { ...own, wallMs: 1500 } : own
    },
  })
  withParity(bench, async () => parityOf(4000, 4000))
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 0)
  const stdout = bench.stdout.join('\n')
  assert.match(
    stdout,
    speedRow('swr', '100.0% (100/100)', '0.200', '1.500', { cold: '0.80: not met' }),
  )
  assert.match(
    stdout,
    /\] 1 of 7 measured suites are slower than Jest cold \(reported, not gated\)/,
  )
  assert.match(stdout, /VERDICT: GO, PROVISIONAL \(local\)/)
  assert.doesNotMatch(stdout, /NO-GO|miss the speed gate/)
})

test('a cold run that fails is NO-GO and exit 1, though a cold ratio never gates', async (t) => {
  const bench = await setup(t, {
    onRun: async (index, paths, request) => {
      const own = await bySubject(index, paths, request)
      const failing =
        isProvino(request) && corpusSuiteOf(request) === 'swr' && swrProvinoCalls(bench) === 14
      return failing ? { ...own, exitCode: 1 } : own
    },
  })
  withParity(bench, async () => parityOf(4000, 4000))
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 1)
  const stdout = bench.stdout.join('\n')
  assert.match(stdout, /NO-GO: swr cold: .*failing run, so there is no ratio/)
  assert.match(stdout, /swr .* reported FAIL /)
  assert.match(stdout, /VERDICT: NO-GO/)
})

test("a corpus read that leaves out more of the reference's tests than R2's cap fails parity, however well the rest matches", async (t) => {
  const bench = await setup(t, {
    onRun: bySubject,
    corpus: (dir) =>
      fakeCorpusHost(dir, {
        read: async (name) => (name === 'swr' ? fakeReport(97, 97, 100) : fakeReport(98, 98, 100)),
      }),
  })
  withParity(bench, async () => parityOf(4000, 4000))
  assert.equal(await bench.run(['kill-check', '--out', bench.out]), 1)
  const stdout = bench.stdout.join('\n')
  assert.match(
    stdout,
    /NO-GO: swr parity: 3 of 100 reference tests were left out of the comparison \(3\.0%\), over R2's cap of 2%/,
  )
  // 2 of 100 is the cap itself, which passes.
  assert.doesNotMatch(stdout, /NO-GO: mobx parity/)
  const stderr = bench.stderr.join('\n')
  assert.match(
    stderr,
    /\] swr FAIL status parity \(provino\): 97\/97 compared tests have the same status \(3 of 100 reference tests excluded, 0 of them flaky\)/,
  )
  assert.match(stderr, /\] swr {3}excluded 3\.0% of the reference's tests, over R2's cap of 2%/)
})

test('run holds one Provino runner at both tiers and a pool, each labelled in the record and summary', async (t) => {
  const bench = await setup(t)
  const code = await bench.run([
    'run',
    'app-1',
    '--runner',
    'jest',
    '--runner',
    'provino-native',
    '--isolation',
    'registry',
    '--isolation',
    'none',
    '--pool',
    'threads',
    '--out',
    bench.out,
    ...SHORT,
  ])
  assert.equal(code, 0)
  const record = await readRecord(bench.out)
  const warm = record.results.filter((result) => result.cache === 'warm')
  assert.deepEqual(
    warm.map((result) => [result.subject.runner, result.subject.isolation]),
    [
      ['jest', 'runner-default'],
      ['provino:native:threads', 'registry'],
      ['provino:native:threads', 'none'],
    ],
  )
  for (const result of warm.slice(1)) assert.match(result.subject.command, / --pool threads$/)
  assert.match(warm[2]?.subject.command ?? '', /provino\.none\.config\.ts --pool threads$/)
  const summary = bench.stdout.join('\n')
  assert.match(summary, /provino:native:threads [^\n]*\(registry\)/)
  assert.match(summary, /provino:native:threads [^\n]*\(none\)/)
  assert.match(summary, /app-1 provino:native:threads \(none\)\/jest warm/)
})

test('run without --pool or --isolation keeps the plain subject ids', async (t) => {
  const bench = await setup(t)
  assert.equal(
    await bench.run(['run', 'app-1', '--runner', 'provino-native', '--out', bench.out, ...SHORT]),
    0,
  )
  const record = await readRecord(bench.out)
  assert.equal(record.results[0]?.subject.runner, 'provino:native')
  assert.ok(!record.results[0]?.subject.command.includes('--pool'))
})

test('a pinned run on a machine that is not tuned is refused before any run, naming each condition', async (t) => {
  const bench = await setup(t, { tuning: { ...TUNED, smt: 'on', governor: 'powersave' } })
  assert.equal(
    await bench.run(runArgs(bench.out, '--label', 'pinned', '--warm', '10', '--cold', '5')),
    1,
  )
  const text = bench.stderr.join('\n')
  assert.match(text, /BENCH_NOT_PINNED/)
  assert.match(text, /governor/)
  assert.match(text, /smt/)
  assert.doesNotMatch(text, /turbo/)
  assert.equal(bench.calls.length, 0, 'no run may start on an untuned machine')
  assert.equal(await exists(bench.out), false)
})

test('a pinned run where no tuning can be read (not Linux) is refused', async (t) => {
  const bench = await setup(t, { tuning: undefined })
  assert.equal(
    await bench.run(runArgs(bench.out, '--label', 'pinned', '--warm', '10', '--cold', '5')),
    1,
  )
  assert.match(bench.stderr.join('\n'), /BENCH_NOT_PINNED.*linux/s)
  assert.equal(bench.calls.length, 0)
})

test('a pinned run on a tuned machine records the tuning and governor, and local and desktop do not need one', async (t) => {
  const tuned = await setup(t, { tuning: TUNED })
  assert.equal(
    await tuned.run(runArgs(tuned.out, '--label', 'pinned', '--warm', '10', '--cold', '5')),
    0,
  )
  const record = await readRecord(tuned.out)
  assert.deepEqual(record.machine.tuning, TUNED)
  assert.equal(record.machine.governor, undefined, 'the governor is in the tuning only')

  const untuned = await setup(t, { tuning: { ...TUNED, turbo: 'on' } })
  assert.equal(await untuned.run(runArgs(untuned.out, ...SHORT)), 0)
  assert.equal((await readRecord(untuned.out)).machine.tuning?.turbo, 'on')
})

test('the record keeps the tuning read after the runs, and refuses a pinned one that drifted', async (t) => {
  let reads = 0
  const bench = await setup(t, {
    readTuning: () => (reads++ === 0 ? TUNED : { ...TUNED, turbo: 'on' }),
  })
  assert.equal(
    await bench.run(runArgs(bench.out, '--label', 'pinned', '--warm', '10', '--cold', '5')),
    1,
  )
  assert.match(bench.stderr.join('\n'), /BENCH_NOT_PINNED.*turbo/s)
  assert.ok(bench.calls.length > 0, 'the runs happened: the first read passed')
  assert.equal(await exists(bench.out), false)
})

test('tuning prints each condition and exits 1 while one fails', async (t) => {
  const good = await setup(t, { repo: false, tuning: TUNED })
  assert.equal(await good.run(['tuning']), 0)
  assert.match(good.stdout.join('\n'), /ok\s+governor/)
  const bad = await setup(t, { repo: false, tuning: { ...TUNED, turbo: 'on' } })
  assert.equal(await bad.run(['tuning']), 1)
  const text = bad.stdout.join('\n')
  assert.match(text, /FAIL turbo/)
  assert.match(text, /fix: Intel: echo 1/)
})

test('pinned-days reads saved records and passes or fails the 3-day bar', async (t) => {
  const bench = await setup(t, { repo: false })
  const files: string[] = []
  for (const [day, warm] of [
    ['10', 1000],
    ['11', 1005],
    ['12', 995],
  ] as const) {
    const file = join(bench.dir, `day-${day}.json`)
    await writeFile(file, pinnedRecordJson(`2026-12-${day}T08:00:00.000Z`, { warm }))
    files.push(file)
  }
  assert.equal(await bench.run(['pinned-days', ...files]), 0)
  assert.match(bench.stdout.join('\n'), /PASS/)

  const drift = join(bench.dir, 'day-13.json')
  await writeFile(drift, pinnedRecordJson('2026-12-13T08:00:00.000Z', { warm: 1200 }))
  bench.stdout.length = 0
  assert.equal(await bench.run(['pinned-days', ...files, drift]), 1)
  assert.match(bench.stdout.join('\n'), /FAIL/)

  assert.equal(await bench.run(['pinned-days', join(bench.dir, 'missing.json')]), 1)
  assert.match(bench.stderr.join('\n'), /BENCH_DAYS_INVALID/)
})
