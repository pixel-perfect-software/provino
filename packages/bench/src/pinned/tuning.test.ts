import assert from 'node:assert/strict'
import { test } from 'provino'
import { BenchError } from '../errors.ts'
import {
  formatCpuList,
  type HostProbe,
  parseCpuList,
  readTuning,
  requirePinnedMachine,
  tuningConditions,
} from './tuning.ts'

const CPU = '/sys/devices/system/cpu'

// A tuned Intel host seen from inside the container: cores 2-5 of 0-7 pinned and isolated.
function files(overrides: Readonly<Record<string, string | undefined>> = {}) {
  const base: Record<string, string | undefined> = {
    [`${CPU}/online`]: '0-7\n',
    [`${CPU}/isolated`]: '2-5\n',
    [`${CPU}/smt/control`]: 'off\n',
    [`${CPU}/intel_pstate/no_turbo`]: '1\n',
    '/proc/self/status': 'Name:\tnode\nCpus_allowed_list:\t2-5\nMems_allowed:\t1\n',
    '/run/.containerenv': '',
  }
  for (const core of [0, 1, 2, 3, 4, 5, 6, 7])
    base[`${CPU}/cpu${core}/cpufreq/scaling_governor`] = 'performance\n'
  return { ...base, ...overrides }
}

function probe(
  contents: Readonly<Record<string, string | undefined>>,
  options: {
    readonly platform?: NodeJS.Platform
    readonly container?: boolean
    readonly external?: boolean
  } = {},
): HostProbe {
  return {
    platform: options.platform ?? 'linux',
    env: options.container === false ? {} : { PROVINO_BENCH_CONTAINER: '1' },
    read: (path) => contents[path],
    externalNetwork: () => options.external === true,
  }
}

function failing(tuning: ReturnType<typeof readTuning>): string[] {
  return tuningConditions(tuning)
    .filter((condition) => !condition.ok)
    .map((condition) => condition.id)
}

test('core lists parse and print as the kernel writes them', () => {
  assert.deepEqual(parseCpuList('0-3,8,10-11\n'), [0, 1, 2, 3, 8, 10, 11])
  assert.deepEqual(parseCpuList(''), [])
  assert.equal(parseCpuList('2-x'), undefined)
  assert.equal(parseCpuList('5-2'), undefined)
  assert.equal(formatCpuList([0, 1, 2, 3, 8, 10, 11]), '0-3,8,10-11')
  assert.equal(formatCpuList([]), '')
})

test('a fully tuned host reads back every condition and fails none', () => {
  const tuning = readTuning(probe(files()))
  assert.deepEqual(tuning, {
    governor: 'performance',
    turbo: 'off',
    turboControl: 'intel_pstate/no_turbo',
    smt: 'off',
    pinnedCores: '2-5',
    isolatedCores: '2-5',
    onlineCores: '0-7',
    container: true,
    networkOff: true,
  })
  assert.deepEqual(failing(tuning), [])
  assert.doesNotThrow(() => requirePinnedMachine(tuning))
})

test('the AMD and acpi-cpufreq boost switch is read when intel_pstate is absent', () => {
  const on = readTuning(
    probe(files({ [`${CPU}/intel_pstate/no_turbo`]: undefined, [`${CPU}/cpufreq/boost`]: '1\n' })),
  )
  assert.equal(on?.turbo, 'on')
  assert.equal(on?.turboControl, 'cpufreq/boost')
  assert.deepEqual(failing(on), ['turbo'])
  const off = readTuning(
    probe(files({ [`${CPU}/intel_pstate/no_turbo`]: undefined, [`${CPU}/cpufreq/boost`]: '0\n' })),
  )
  assert.equal(off?.turbo, 'off')
  assert.deepEqual(failing(off), [])
})

test('turbo is on when any switch present says so, and unknown when none exists', () => {
  const both = readTuning(probe(files({ [`${CPU}/cpufreq/boost`]: '1\n' })))
  assert.equal(both?.turbo, 'on')
  assert.equal(both?.turboControl, 'intel_pstate/no_turbo,cpufreq/boost')
  const none = readTuning(probe(files({ [`${CPU}/intel_pstate/no_turbo`]: undefined })))
  assert.equal(none?.turbo, 'unknown')
  assert.equal(none?.turboControl, 'none')
  assert.deepEqual(failing(none), ['turbo'])
})

test('each unmet condition is named on its own', () => {
  const cases: readonly [string, Record<string, string | undefined>, string[]][] = [
    ['governor', { [`${CPU}/cpu3/cpufreq/scaling_governor`]: 'powersave\n' }, ['governor']],
    ['governor unreadable', { [`${CPU}/cpu3/cpufreq/scaling_governor`]: undefined }, ['governor']],
    ['smt on', { [`${CPU}/smt/control`]: 'on\n' }, ['smt']],
    ['smt unknown', { [`${CPU}/smt/control`]: undefined }, ['smt']],
    ['not isolated', { [`${CPU}/isolated`]: '' }, ['isolated']],
    ['partly isolated', { [`${CPU}/isolated`]: '2-4\n' }, ['isolated']],
    ['not pinned', { '/proc/self/status': 'Cpus_allowed_list:\t0-7\n' }, ['pinned', 'isolated']],
  ]
  for (const [name, overrides, expected] of cases) {
    assert.deepEqual(failing(readTuning(probe(files(overrides)))), expected, name)
  }
})

test('a CPU with no SMT passes, and so does smt forceoff', () => {
  assert.deepEqual(
    failing(readTuning(probe(files({ [`${CPU}/smt/control`]: 'notsupported\n' })))),
    [],
  )
  assert.deepEqual(failing(readTuning(probe(files({ [`${CPU}/smt/control`]: 'forceoff\n' })))), [])
})

test('a governor that differs between pinned cores is listed, and refused', () => {
  const tuning = readTuning(
    probe(files({ [`${CPU}/cpu5/cpufreq/scaling_governor`]: 'schedutil\n' })),
  )
  assert.equal(tuning?.governor, 'performance,schedutil')
  assert.deepEqual(failing(tuning), ['governor'])
})

test('outside the container, or with a network interface, the label is refused', () => {
  assert.deepEqual(failing(readTuning(probe(files(), { container: false }))), ['container'])
  assert.deepEqual(failing(readTuning(probe(files(), { external: true }))), ['network'])
})

test('the container is read back: the variable alone, or a marker file alone, is not enough', () => {
  const noMarker = files({ '/run/.containerenv': undefined })
  assert.deepEqual(failing(readTuning(probe(noMarker))), ['container'])
  assert.deepEqual(
    failing(readTuning(probe(files({ '/run/.containerenv': undefined, '/.dockerenv': '' })))),
    [],
  )
})

test('a host that is not Linux has no tuning, and is refused with the reason', () => {
  assert.equal(readTuning(probe(files(), { platform: 'darwin' })), undefined)
  assert.deepEqual(
    tuningConditions(undefined).map((condition) => [condition.id, condition.ok, condition.detail]),
    [['linux', false, 'no tuning could be read: this host is not Linux']],
  )
})

test('requirePinnedMachine names every unmet condition and what to run', () => {
  const tuning = readTuning(
    probe(files({ [`${CPU}/smt/control`]: 'on\n', [`${CPU}/intel_pstate/no_turbo`]: '0\n' })),
  )
  assert.throws(
    () => requirePinnedMachine(tuning),
    (error) =>
      error instanceof BenchError &&
      error.code === 'BENCH_NOT_PINNED' &&
      /smt/.test(error.message) &&
      /turbo/.test(error.message) &&
      /no_turbo/.test(error.message) &&
      /smt\/control/.test(error.message) &&
      /use --label local or desktop/.test(error.message),
  )
})
