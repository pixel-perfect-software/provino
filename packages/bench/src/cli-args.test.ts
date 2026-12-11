import assert from 'node:assert/strict'
import { test } from 'provino'
import { parseCli, USAGE } from './cli-args.ts'
import { runCli } from './commands.ts'
import { BenchError } from './errors.ts'
import { code } from './internal/test-helpers.ts'
import { parseSuiteName } from './suites.ts'

function usageError(argv: string[]): void {
  assert.throws(() => parseCli(argv), code('BENCH_USAGE'), argv.join(' '))
}

test('no command, help and --help print usage', () => {
  assert.deepEqual(parseCli([]), { command: 'help' })
  assert.deepEqual(parseCli(['help']), { command: 'help' })
  assert.deepEqual(parseCli(['--help']), { command: 'help' })
})

test('generate takes a suite', () => {
  const parsed = parseCli(['generate', 'app-500'])
  assert.equal(parsed.command, 'generate')
  assert.equal(parsed.command === 'generate' && parsed.suite.files, 500)
})

test('check takes one or more runners, once each', () => {
  const parsed = parseCli([
    'check',
    'isolate-heavy',
    '--runner',
    'jest',
    '--runner',
    'vitest',
    '--runner',
    'jest',
  ])
  assert.equal(parsed.command === 'check' && parsed.runners.join(), 'jest,vitest')
})

test('check and run both take provino beside jest', () => {
  const parsed = parseCli(['check', 'app-500', '--runner', 'jest', '--runner', 'provino'])
  assert.equal(parsed.command === 'check' && parsed.runners.join(), 'jest,provino')
  const run = parseCli(['run', 'app-5', '--runner', 'jest', '--runner', 'provino'])
  assert.equal(run.command === 'run' && run.runners.join(), 'jest,provino')
  assert.match(USAGE, /--runner provino/)
  assert.doesNotMatch(USAGE, /B12|doesn't take it/)
  assert.throws(
    () => parseCli(['run', 'app-5', '--runner', 'mocha']),
    (error) =>
      error instanceof BenchError &&
      /must be jest or vitest or provino or provino-native; got mocha/.test(error.message),
  )
  assert.throws(
    () => parseCli(['check', 'app-5', '--runner', 'mocha']),
    (error) =>
      error instanceof BenchError &&
      /must be jest or vitest or provino or provino-native or provino-vitest; got mocha/.test(
        error.message,
      ),
  )
})

test('check takes provino-vitest beside vitest, and a timed run refuses it', () => {
  const parsed = parseCli(['check', 'app-500', '--runner', 'vitest', '--runner', 'provino-vitest'])
  assert.equal(parsed.command === 'check' && parsed.runners.join(), 'vitest,provino-vitest')
  assert.match(USAGE, /--runner provino-vitest/)
  assert.throws(
    () => parseCli(['run', 'app-5', '--runner', 'provino-vitest']),
    (error) =>
      error instanceof BenchError &&
      /must be jest or vitest or provino or provino-native; got provino-vitest/.test(error.message),
  )
})

test('kill-check takes a label, dry run, out, machine id and timeout, and no suite or run counts', () => {
  assert.deepEqual(parseCli(['kill-check']), {
    command: 'kill-check',
    label: 'local',
    dryRun: false,
    out: undefined,
    machineId: undefined,
    timeoutMs: 30 * 60_000,
  })
  assert.deepEqual(
    parseCli([
      'kill-check',
      '--label',
      'desktop',
      '--out',
      'r.json',
      '--machine-id',
      'box',
      '--timeout',
      '45',
    ]),
    {
      command: 'kill-check',
      label: 'desktop',
      dryRun: false,
      out: 'r.json',
      machineId: 'box',
      timeoutMs: 45 * 60_000,
    },
  )
  const dry = parseCli(['kill-check', '--dry-run'])
  assert.equal(dry.command === 'kill-check' && dry.dryRun, true)
  assert.match(USAGE, /provino-bench kill-check \[--label local\|desktop\|pinned\] \[--dry-run\]/)
  for (const bad of [
    ['kill-check', 'app-500'],
    ['kill-check', '--warm', '3'],
    ['kill-check', '--cold', '3'],
    ['kill-check', '--runner', 'jest'],
    ['kill-check', '--label', 'nope'],
    ['kill-check', '--out', ' '],
    ['kill-check', '--dry-run', '--label', 'desktop'],
    ['kill-check', '--dry-run', '--label', 'pinned'],
  ]) {
    assert.throws(() => parseCli(bad), code('BENCH_USAGE'), bad.join(' '))
  }
})

test('--dry-run belongs to kill-check only', () => {
  for (const argv of [
    ['run', 'app-5', '--runner', 'jest', '--dry-run'],
    ['check', 'app-5', '--runner', 'jest', '--dry-run'],
    ['generate', 'app-5', '--dry-run'],
  ]) {
    assert.throws(() => parseCli(argv), code('BENCH_USAGE'), argv.join(' '))
  }
})

test('check takes the same --timeout as run, with the same default', () => {
  const timeout = (...rest: string[]) => parseCli(['check', 'app-5', '--runner', 'jest', ...rest])
  assert.equal((timeout() as { timeoutMs: number }).timeoutMs, 30 * 60_000)
  assert.equal((timeout('--timeout', '45') as { timeoutMs: number }).timeoutMs, 45 * 60_000)
  for (const bad of ['0', '1.5', 'soon', '', '35792']) {
    usageError(['check', 'app-5', '--runner', 'jest', '--timeout', bad])
  }
})

test('run defaults to 10 warm runs, 5 cold runs and the local label', () => {
  const parsed = parseCli(['run', 'app-50', '--runner', 'jest'])
  assert.equal(parsed.command, 'run')
  if (parsed.command !== 'run') return
  assert.equal(parsed.warm, 10)
  assert.equal(parsed.cold, 5)
  assert.equal(parsed.label, 'local')
  assert.equal(parsed.out, undefined)
  assert.equal(parsed.machineId, undefined)
  assert.equal(parsed.timeoutMs, 30 * 60_000)
})

test('run takes every option', () => {
  const parsed = parseCli([
    'run',
    'mock-heavy-500',
    '--runner',
    'jest',
    '--runner',
    'vitest',
    '--warm',
    '12',
    '--cold',
    '6',
    '--label',
    'desktop',
    '--out',
    'x.json',
    '--machine-id',
    'box-1',
    '--timeout',
    '45',
  ])
  assert.equal(parsed.command, 'run')
  if (parsed.command !== 'run') return
  assert.deepEqual(
    [
      parsed.runners.join(),
      parsed.warm,
      parsed.cold,
      parsed.label,
      parsed.out,
      parsed.machineId,
      parsed.timeoutMs,
    ],
    ['jest,vitest', 12, 6, 'desktop', 'x.json', 'box-1', 45 * 60_000],
  )
})

test('usage errors have a stable code', () => {
  usageError(['check', 'app-5'])
  usageError(['run', 'app-5'])
  usageError(['run', 'app-5', '--runner', 'mocha'])
  usageError(['run', 'app-5', '--runner', 'jest', '--label', 'prod'])
  usageError(['run', 'app-5', '--runner', 'jest', '--warm', '0'])
  usageError(['run', 'app-5', '--runner', 'jest', '--cold', 'many'])
  usageError(['run', 'app-5', '--runner', 'jest', '--nonsense'])
  usageError(['run'])
  usageError(['bench', 'app-5'])
  usageError(['generate', 'app-5', 'extra'])
})

test('run counts are plain positive integers, not whatever Number() accepts', () => {
  for (const bad of [
    '1e21',
    '1e1',
    ' 7',
    '7 ',
    '+7',
    '0x10',
    '1.0',
    '07',
    '-1',
    '0',
    '',
    '99999999999999999999',
  ]) {
    usageError(['run', 'app-5', '--runner', 'jest', '--warm', bad])
    usageError(['run', 'app-5', '--runner', 'jest', '--cold', bad])
  }
  const parsed = parseCli(['run', 'app-5', '--runner', 'jest', '--warm', '12', '--cold', '3'])
  assert.deepEqual(parsed.command === 'run' && [parsed.warm, parsed.cold], [12, 3])
})

function protocolError(argv: string[]): void {
  assert.throws(
    () => parseCli(argv),
    (error) =>
      code('BENCH_USAGE')(error) && /at least 10 warm and 5 cold/.test((error as Error).message),
    argv.join(' '),
  )
}

test('desktop and pinned records need the R5 protocol: at least 10 warm and 5 cold runs', () => {
  for (const label of ['desktop', 'pinned']) {
    const base = ['run', 'app-5', '--runner', 'jest', '--label', label]
    protocolError([...base, '--warm', '1', '--cold', '1'])
    protocolError([...base, '--warm', '9', '--cold', '5'])
    protocolError([...base, '--warm', '10', '--cold', '4'])
    protocolError([...base, '--warm', '2'])
    protocolError([...base, '--cold', '2'])
    const exact = parseCli([...base, '--warm', '10', '--cold', '5'])
    assert.equal(exact.command === 'run' && exact.label, label)
    assert.equal(parseCli(base).command, 'run')
  }
})

test('a local run below the protocol is allowed; the summary warns about it', () => {
  const parsed = parseCli(['run', 'app-5', '--runner', 'jest', '--warm', '1', '--cold', '1'])
  assert.deepEqual(parsed.command === 'run' && [parsed.label, parsed.warm, parsed.cold], [
    'local',
    1,
    1,
  ])
})

test('--timeout is whole minutes, at least one, and small enough for a timer', () => {
  const timeout = (value: string) =>
    parseCli(['run', 'app-5', '--runner', 'jest', '--timeout', value])
  assert.equal((timeout('1') as { timeoutMs: number }).timeoutMs, 60_000)
  assert.equal((timeout('35791') as { timeoutMs: number }).timeoutMs, 35791 * 60_000)
  for (const bad of ['0', '1.5', '1e1', 'soon', '', '35792']) {
    usageError(['run', 'app-5', '--runner', 'jest', '--timeout', bad])
  }
})

test('an empty --out or --machine-id is rejected', () => {
  for (const flag of ['--out', '--machine-id']) {
    for (const empty of ['', '   ']) {
      usageError(['run', 'app-5', '--runner', 'jest', flag, empty])
    }
  }
})

test('an option that does not apply to the command is rejected rather than ignored', () => {
  usageError(['generate', 'app-5', '--runner', 'jest'])
  usageError(['generate', 'app-5', '--label', 'pinned'])
  usageError(['generate', 'app-5', '--warm', '3'])
  usageError(['check', 'app-5', '--runner', 'jest', '--label', 'pinned'])
  usageError(['check', 'app-5', '--runner', 'jest', '--warm', '3'])
  usageError(['check', 'app-5', '--runner', 'jest', '--cold', '3'])
  usageError(['check', 'app-5', '--runner', 'jest', '--out', 'x.json'])
  usageError(['check', 'app-5', '--runner', 'jest', '--machine-id', 'x'])
  assert.equal(parseCli(['check', 'app-5', '--runner', 'jest']).command, 'check')
  assert.equal(parseCli(['generate', 'app-5']).command, 'generate')
  assert.throws(
    () => parseCli(['check', 'app-5', '--runner', 'jest', '--label', 'pinned']),
    (error) => error instanceof BenchError && /--label does not apply to check/.test(error.message),
  )
})

test('an unknown suite is reported as such', () => {
  assert.throws(() => parseCli(['generate', 'jsdom']), code('BENCH_UNKNOWN_SUITE'))
})

test('runCli prints usage for help and exits 2 on a usage error, without running anything', async () => {
  const out: string[] = []
  const err: string[] = []
  const io = { out: (text: string) => out.push(text), err: (text: string) => err.push(text) }
  assert.equal(await runCli(['--help'], io), 0)
  assert.match(out.join('\n'), /provino-bench generate <suite>/)
  assert.equal(await runCli(['run', 'app-5'], io), 2)
  assert.match(err.join('\n'), /BENCH_USAGE: pass at least one --runner/)
  assert.equal(await runCli(['generate', 'nope'], io), 1)
  assert.match(err.join('\n'), /BENCH_UNKNOWN_SUITE/)
  // a kill-check usage error exits 2 before anything runs
  err.length = 0
  assert.equal(await runCli(['kill-check', 'app-500'], io), 2)
  assert.match(err.join('\n'), /BENCH_USAGE: kill-check takes no suite/)
  assert.equal(await runCli(['kill-check', '--dry-run', '--label', 'pinned'], io), 2)
})

test('provino-native is a timed runner, and --bin picks the Provino bin for check and run', () => {
  const check = parseCli(['check', 'app-5', '--runner', 'jest', '--runner', 'provino-native'])
  assert.equal(check.command === 'check' && check.runners.join(), 'jest,provino-native')
  assert.equal(check.command === 'check' && check.bin, 'source')
  const run = parseCli(['run', 'app-5', '--runner', 'provino-native', '--bin', 'built'])
  assert.equal(run.command === 'run' && run.runners.join(), 'provino-native')
  assert.equal(run.command === 'run' && run.bin, 'built')
  assert.match(USAGE, /--runner provino-native/)
  assert.match(USAGE, /--bin source\|built/)
  assert.throws(
    () => parseCli(['check', 'app-5', '--runner', 'jest', '--bin', 'dist']),
    (error) =>
      error instanceof BenchError && /--bin must be source or built; got dist/.test(error.message),
  )
})

test('--bin applies to check and run only', () => {
  for (const argv of [
    ['list-tests', 'dir', '--bin', 'built'],
    ['generate', 'app-5', '--bin', 'built'],
    ['kill-check', '--bin', 'built'],
  ]) {
    assert.throws(
      () => parseCli(argv),
      (error) =>
        error instanceof BenchError &&
        error.code === 'BENCH_USAGE' &&
        /--bin does not apply/.test(error.message),
      argv.join(' '),
    )
  }
})

test('profile takes a suite, exactly one of its runners, and its own options', () => {
  const parsed = parseCli([
    'profile',
    'app-5',
    '--runner',
    'provino-native',
    '--bin',
    'built',
    '--cache',
    'cold',
    '--pool',
    'threads',
    '--maxWorkers',
    '2',
    '--interval',
    '250',
    '--out',
    'here',
    '--timeout',
    '3',
    '--isolation',
    'none',
  ])
  assert.deepEqual(parsed, {
    command: 'profile',
    target: {
      kind: 'suite',
      suite: parseSuiteName('app-5'),
      runner: 'provino-native',
      bin: 'built',
      cache: 'cold',
      pool: 'threads',
      maxWorkers: 2,
      isolation: 'none',
    },
    intervalUs: 250,
    out: 'here',
    timeoutMs: 180_000,
  })
  const defaults = parseCli(['profile', 'app-5', '--runner', 'jest'])
  assert.equal(defaults.command === 'profile' && defaults.intervalUs, 1000)
  assert.equal(
    defaults.command === 'profile' && defaults.target.kind === 'suite' && defaults.target.isolation,
    undefined,
  )
  const realm = parseCli(['profile', 'app-5', '--runner', 'provino', '--isolation', 'realm'])
  assert.equal(
    realm.command === 'profile' && realm.target.kind === 'suite' && realm.target.isolation,
    'realm',
  )
  assert.equal(
    defaults.command === 'profile' && defaults.target.kind === 'suite' && defaults.target.cache,
    'warm',
  )
  assert.match(USAGE, /provino-bench profile --self/)
})

test('profile --self takes no suite, runner, bin, cache, pool or worker count', () => {
  const parsed = parseCli(['profile', '--self', '--interval', '500'])
  assert.deepEqual(parsed, {
    command: 'profile',
    target: { kind: 'self' },
    intervalUs: 500,
    out: undefined,
    timeoutMs: 1_800_000,
  })
  for (const argv of [
    ['profile', 'app-5', '--self'],
    ['profile', '--self', '--runner', 'provino'],
    ['profile', '--self', '--bin', 'built'],
    ['profile', '--self', '--cache', 'cold'],
    ['profile', '--self', '--pool', 'forks'],
    ['profile', '--self', '--maxWorkers', '2'],
    ['profile', '--self', '--isolation', 'realm'],
  ]) {
    usageError(argv)
  }
})

test('profile refuses what it cannot run', () => {
  for (const argv of [
    ['profile', 'app-5'],
    ['profile', 'app-5', '--runner', 'vitest'],
    ['profile', 'app-5', '--runner', 'provino', '--runner', 'jest'],
    ['profile', 'app-5', '--runner', 'jest', '--pool', 'forks'],
    ['profile', 'app-5', '--runner', 'jest', '--bin', 'built'],
    ['profile', 'app-5', '--runner', 'provino', '--pool', 'inline'],
    ['profile', 'app-5', '--runner', 'provino', '--cache', 'hot'],
    ['profile', 'app-5', '--runner', 'provino', '--interval', '0'],
    ['profile', 'app-5', '--runner', 'provino', '--interval', '2000000'],
    ['profile', 'app-5', '--runner', 'provino', '--maxWorkers', 'many'],
    ['profile', 'app-5', '--runner', 'provino', '--label', 'local'],
    ['profile', 'app-5', '--runner', 'jest', '--isolation', 'registry'],
    ['profile', 'app-5', '--runner', 'provino-native', '--isolation', 'realm'],
    ['profile', 'app-5', '--runner', 'provino', '--isolation', 'realm', '--isolation', 'none'],
    ['profile', 'app-5', '--runner', 'provino', '--isolation', 'process'],
    ['profile'],
  ]) {
    usageError(argv)
  }
  // The new options belong to profile only.
  for (const flag of ['--cache', '--pool', '--interval']) {
    usageError(['check', 'app-5', '--runner', 'jest', flag, '1'])
  }
  usageError(['check', 'app-5', '--runner', 'jest', '--self'])
})

test('--isolation and --pool repeat on check and run, once each, for the Provino runners', () => {
  const run = parseCli([
    'run',
    'app-5',
    '--runner',
    'jest',
    '--runner',
    'provino-native',
    '--isolation',
    'registry',
    '--isolation',
    'none',
    '--isolation',
    'none',
    '--pool',
    'threads',
  ])
  assert.equal(run.command === 'run' && run.isolations.join(), 'registry,none')
  assert.equal(run.command === 'run' && run.pools.join(), 'threads')
  const check = parseCli(['check', 'app-5', '--runner', 'provino', '--pool', 'forks'])
  assert.equal(check.command === 'check' && check.isolations.length, 0)
  assert.equal(check.command === 'check' && check.pools.join(), 'forks')
  const plain = parseCli(['run', 'app-5', '--runner', 'provino-native'])
  assert.deepEqual(plain.command === 'run' && [plain.isolations, plain.pools], [[], []])
  assert.match(USAGE, /--pool forks\|threads/)
})

test('--isolation realm is for the Jest dialect: provino takes it, provino-native is a usage error', () => {
  for (const command of ['run', 'check']) {
    const parsed = parseCli([
      command,
      'app-5',
      '--runner',
      'jest',
      '--runner',
      'provino',
      '--isolation',
      'realm',
    ])
    assert.equal(
      (parsed.command === 'run' || parsed.command === 'check') && parsed.isolations.join(),
      'realm',
    )
    usageError([command, 'app-5', '--runner', 'provino-native', '--isolation', 'realm'])
    usageError([
      command,
      'app-5',
      '--runner',
      'provino',
      '--runner',
      'provino-native',
      '--isolation',
      'realm',
    ])
  }
  assert.match(USAGE, /--isolation registry\|none\|realm/)
})

test('--isolation and --pool are refused for a run of only jest or vitest, and for bad values', () => {
  for (const command of ['run', 'check']) {
    usageError([command, 'app-5', '--runner', 'jest', '--pool', 'threads'])
    usageError([command, 'app-5', '--runner', 'vitest', '--runner', 'jest', '--isolation', 'none'])
    usageError([command, 'app-5', '--runner', 'provino', '--pool', 'inline'])
    usageError([command, 'app-5', '--runner', 'provino', '--isolation', 'process'])
  }
  usageError(['kill-check', '--isolation', 'none'])
  usageError(['profile', 'app-5', '--runner', 'provino', '--pool', 'forks', '--pool', 'threads'])
  usageError(['profile', 'app-5', '--runner', 'provino', '--pool', 'forks', '--pool', 'forks'])
  usageError([
    'profile',
    'app-5',
    '--runner',
    'provino',
    '--isolation',
    'none',
    '--isolation',
    'none',
  ])
})

test('tuning takes nothing, and pinned-days takes record files', () => {
  assert.deepEqual(parseCli(['tuning']), { command: 'tuning' })
  usageError(['tuning', 'app-5'])
  usageError(['tuning', '--label', 'pinned'])
  assert.deepEqual(parseCli(['pinned-days', 'a.json', 'b.json', 'c.json']), {
    command: 'pinned-days',
    files: ['a.json', 'b.json', 'c.json'],
  })
  usageError(['pinned-days'])
  usageError(['pinned-days', 'a.json', '--out', 'x'])
  assert.match(USAGE, /provino-bench tuning/)
  assert.match(USAGE, /provino-bench pinned-days <record\.json>/)
})
