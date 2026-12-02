import { readFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { CONTAINER_ENV } from '@provino/harness'
import type { BenchTuning } from '@provino/types'
import { BenchError } from '../errors.ts'

// What the `pinned` label demands of the machine (Track 12 R5, DECISIONS D66): a fixed governor,
// turbo off, SMT off, the workers pinned to isolated cores, inside the bench container with no
// network. Nothing is assumed: each value is read from `/sys` and `/proc`, recorded, and judged.
// Every read goes through a `HostProbe`, so the judging is tested on fixtures; `readHostTuning`
// is the one place that touches the real machine.

const CPU = '/sys/devices/system/cpu'

/**
 * What the tuning reads need from the machine. `read` returns a file's text, or `undefined` when it
 * is missing or unreadable.
 * @public
 */
export interface HostProbe {
  readonly platform: NodeJS.Platform
  readonly env: Readonly<Record<string, string | undefined>>
  read(path: string): string | undefined
  /** Whether any network interface besides loopback exists. */
  externalNetwork(): boolean
}

/**
 * A kernel CPU list (`0-3,8`) as core numbers; `[]` for an empty list, `undefined` when it isn't
 * one.
 * @public
 */
export function parseCpuList(text: string): readonly number[] | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return []
  const cores = new Set<number>()
  for (const part of trimmed.split(',')) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(part.trim())
    if (match === null) return undefined
    const first = Number(match[1])
    const last = match[2] === undefined ? first : Number(match[2])
    if (last < first || last > 65_535) return undefined
    for (let core = first; core <= last; core++) cores.add(core)
  }
  return [...cores].sort((a, b) => a - b)
}

/**
 * Core numbers as a kernel CPU list: `[0, 1, 2, 3, 8]` is `0-3,8`.
 * @public
 */
export function formatCpuList(cores: readonly number[]): string {
  const sorted = [...new Set(cores)].sort((a, b) => a - b)
  const parts: string[] = []
  for (let index = 0; index < sorted.length; ) {
    const first = sorted[index] as number
    let last = first
    index++
    while (index < sorted.length && sorted[index] === last + 1) {
      last = sorted[index] as number
      index++
    }
    parts.push(first === last ? String(first) : `${first}-${last}`)
  }
  return parts.join(',')
}

function cpuList(probe: HostProbe, path: string): readonly number[] {
  return parseCpuList(probe.read(path) ?? '') ?? []
}

function governorOf(probe: HostProbe, pinned: readonly number[]): string {
  if (pinned.length === 0) return 'unreadable'
  const seen = new Set<string>()
  for (const core of pinned) {
    const governor = probe.read(`${CPU}/cpu${core}/cpufreq/scaling_governor`)?.trim()
    if (governor === undefined || governor === '') return 'unreadable'
    seen.add(governor)
  }
  return [...seen].sort().join(',')
}

// Intel's `no_turbo` is 1 when turbo is off; the generic `cpufreq/boost` (AMD, acpi-cpufreq) is 0.
// A switch that exists and says on makes turbo on, whatever the other says.
function turboOf(probe: HostProbe): Pick<BenchTuning, 'turbo' | 'turboControl'> {
  const states: boolean[] = []
  const controls: string[] = []
  const noTurbo = probe.read(`${CPU}/intel_pstate/no_turbo`)?.trim()
  if (noTurbo === '0' || noTurbo === '1') {
    states.push(noTurbo === '0')
    controls.push('intel_pstate/no_turbo')
  }
  const boost = probe.read(`${CPU}/cpufreq/boost`)?.trim()
  if (boost === '0' || boost === '1') {
    states.push(boost === '1')
    controls.push('cpufreq/boost')
  }
  if (states.length === 0) return { turbo: 'unknown', turboControl: 'none' }
  return { turbo: states.includes(true) ? 'on' : 'off', turboControl: controls.join(',') }
}

function smtOf(probe: HostProbe): BenchTuning['smt'] {
  switch (probe.read(`${CPU}/smt/control`)?.trim()) {
    case 'on':
      return 'on'
    case 'off':
    case 'forceoff':
      return 'off'
    case 'notsupported':
      return 'unsupported'
    default:
      return 'unknown'
  }
}

/**
 * The machine's tuning as the kernel reports it, or `undefined` off Linux (there is nothing to
 * read: a `pinned` label is refused there).
 * @public
 */
export function readTuning(probe: HostProbe): BenchTuning | undefined {
  if (probe.platform !== 'linux') return undefined
  const status = /^Cpus_allowed_list:\s*(.*)$/m.exec(probe.read('/proc/self/status') ?? '')
  const pinned = parseCpuList(status?.[1] ?? '') ?? []
  return {
    governor: governorOf(probe, pinned),
    ...turboOf(probe),
    smt: smtOf(probe),
    pinnedCores: formatCpuList(pinned),
    isolatedCores: formatCpuList(cpuList(probe, `${CPU}/isolated`)),
    onlineCores: formatCpuList(cpuList(probe, `${CPU}/online`)),
    // The variable only says the image was built for the job; the engine's marker file says a
    // container is running it.
    container:
      probe.env[CONTAINER_ENV] === '1' &&
      (probe.read('/run/.containerenv') !== undefined || probe.read('/.dockerenv') !== undefined),
    networkOff: !probe.externalNetwork(),
  }
}

/**
 * Reads this machine's tuning.
 * @public
 */
export function readHostTuning(): BenchTuning | undefined {
  return readTuning({
    platform: process.platform,
    env: process.env,
    read: (path) => {
      try {
        return readFileSync(path, 'utf8')
      } catch {
        return undefined
      }
    },
    externalNetwork: () =>
      Object.values(networkInterfaces()).some((list) =>
        (list ?? []).some((address) => !address.internal),
      ),
  })
}

/**
 * One condition the `pinned` label needs, whether it holds, and the host command that makes it so.
 * @public
 */
export interface TuningCondition {
  readonly id:
    | 'linux'
    | 'container'
    | 'network'
    | 'governor'
    | 'turbo'
    | 'smt'
    | 'pinned'
    | 'isolated'
  readonly ok: boolean
  readonly detail: string
  /** Where to fix it: the commands run on the host, as root, not in the container. */
  readonly fix: string
}

function subsetOf(inner: readonly number[], outer: readonly number[]): boolean {
  const allowed = new Set(outer)
  return inner.every((core) => allowed.has(core))
}

/**
 * Judges a tuning against what `pinned` demands. Off Linux (`tuning` undefined) the one condition
 * is `linux`. The conditions are in the order a setup fixes them.
 * @public
 */
export function tuningConditions(tuning: BenchTuning | undefined): readonly TuningCondition[] {
  if (tuning === undefined) {
    return [
      {
        id: 'linux',
        ok: false,
        detail: 'no tuning could be read: this host is not Linux',
        fix: 'run on the Linux bench machine, inside the bench container',
      },
    ]
  }
  const pinned = parseCpuList(tuning.pinnedCores) ?? []
  const online = parseCpuList(tuning.onlineCores) ?? []
  const isolated = parseCpuList(tuning.isolatedCores) ?? []
  const restricted = pinned.length > 0 && pinned.length < online.length
  return [
    {
      id: 'container',
      ok: tuning.container,
      detail: tuning.container
        ? 'inside the bench container'
        : `not inside the bench container (${CONTAINER_ENV} is not 1, or no /run/.containerenv or /.dockerenv)`,
      fix: 'run the bench through the container image (wiki/pinned-bench.md)',
    },
    {
      id: 'network',
      ok: tuning.networkOff,
      detail: tuning.networkOff
        ? 'no network interface but loopback'
        : 'a network interface besides loopback exists',
      fix: 'start the container with --network none',
    },
    {
      id: 'governor',
      ok: tuning.governor === 'performance',
      detail: `governor of the pinned cores: ${tuning.governor}`,
      fix: 'echo performance | sudo tee /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor',
    },
    {
      id: 'turbo',
      ok: tuning.turbo === 'off',
      detail: `turbo ${tuning.turbo} (read from ${tuning.turboControl})`,
      fix: 'Intel: echo 1 | sudo tee /sys/devices/system/cpu/intel_pstate/no_turbo; AMD or acpi-cpufreq: echo 0 | sudo tee /sys/devices/system/cpu/cpufreq/boost',
    },
    {
      id: 'smt',
      ok: tuning.smt === 'off' || tuning.smt === 'unsupported',
      detail: `SMT ${tuning.smt}`,
      fix: 'echo off | sudo tee /sys/devices/system/cpu/smt/control',
    },
    {
      id: 'pinned',
      ok: restricted,
      detail: restricted
        ? `pinned to cores ${tuning.pinnedCores} of ${tuning.onlineCores}`
        : `not pinned: the process may run on ${tuning.pinnedCores || 'no core'} of ${tuning.onlineCores}`,
      fix: 'start the container with --cpuset-cpus=<the isolated cores>',
    },
    {
      id: 'isolated',
      ok: isolated.length > 0 && pinned.length > 0 && subsetOf(pinned, isolated),
      detail: `pinned cores ${tuning.pinnedCores || 'none'}, isolated cores ${tuning.isolatedCores || 'none'}`,
      fix: 'add isolcpus=<cores> nohz_full=<cores> rcu_nocbs=<cores> to the kernel command line and reboot',
    },
  ]
}

/**
 * The conditions as lines, each `ok` or `FAIL` with its detail, and for a failure the fix.
 * @public
 */
export function formatConditions(conditions: readonly TuningCondition[]): string[] {
  return conditions.flatMap((condition) => [
    `${condition.ok ? 'ok  ' : 'FAIL'} ${condition.id.padEnd(9)} ${condition.detail}`,
    ...(condition.ok ? [] : [`     fix: ${condition.fix}`]),
  ])
}

/**
 * Refuses a `pinned` run on a machine that is not tuned, with `BENCH_NOT_PINNED`, naming every
 * condition that doesn't hold and its fix.
 * @public
 */
export function requirePinnedMachine(tuning: BenchTuning | undefined): void {
  const unmet = tuningConditions(tuning).filter((condition) => !condition.ok)
  if (unmet.length === 0) return
  throw new BenchError(
    'BENCH_NOT_PINNED',
    `refusing a pinned run: ${unmet.map((condition) => condition.id).join(', ')} not met\n${formatConditions(unmet).join('\n')}\nfix them on the bench machine (wiki/pinned-bench.md), or use --label local or desktop`,
  )
}
