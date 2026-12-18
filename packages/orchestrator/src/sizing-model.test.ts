// D301, paired start costs: the bounds the paired rules must meet in the model (`sizing-model.ts`)
// before the pool follows them, each against main's rules (cb2bef03) on the same files. Every
// number here is the model's simulation, not a measurement.
import { describe, expect, it } from 'provino'
import {
  coldStartScenario,
  emptyState,
  type ModelFile,
  type ModelKey,
  type ModelRun,
  type ModelScenario,
  type ModelTrace,
  oracleWall,
  type Rules,
  runModel,
  shortFiles,
} from './sizing-model.ts'

/** Spawn to ready of every key, ms. */
const READY_MS = 150
/** What the pool's clock adds to a file's core time, ms. */
const OVERHEAD_MS = 1
/** Run 0 is cold (an empty cache); runs 1 to 5 are the warm runs. */
const RUNS = 6

const LONG_MS = [8000, 6000, 5000, 4000, 3000, 2500] as const

function longFiles(keyId: string): ModelFile[] {
  return LONG_MS.map((warmMs, index) => ({
    path: `long${index}.test.ts`,
    keyId,
    warmMs,
    sizeBytes: warmMs * 40,
  }))
}

type Scenario = ModelScenario

/** (a) a large per-worker cold start. */
const scenarioA = coldStartScenario
const coldKey = scenarioA().keys[0] as ModelKey

/** (b) long files and no cold start, or (c) with one. */
function scenarioB(coldMs: number): Scenario {
  return {
    keys: [{ keyId: 'k2', readyMs: READY_MS, coldMs }],
    files: [...longFiles('k2'), ...shortFiles('k2', 'b', 150, 302, 20, 2, 120)],
    maxWorkers: 8,
  }
}

/** (f) (a)'s key and (b)'s as two projects under one cap of 12. */
function scenarioF(): Scenario {
  const b = scenarioB(0)
  return { keys: [coldKey, ...b.keys], files: [...scenarioA().files, ...b.files], maxWorkers: 12 }
}

interface Runs {
  readonly traces: readonly ModelTrace[]
  /** The oracle's wall for each run's own order (single-key scenarios). */
  readonly oracle: readonly number[]
}

/** Runs `scenario` from a cold cache through the warm runs under `rules`. */
function runsOf(scenario: Scenario, rules: Rules, extra: Partial<ModelRun> = {}): Runs {
  const state = emptyState()
  const byPath = new Map(scenario.files.map((file) => [file.path, file]))
  const traces: ModelTrace[] = []
  const oracle: number[] = []
  for (let run = 0; run < RUNS; run++) {
    const trace = runModel(state, {
      rules,
      keys: scenario.keys,
      files: scenario.files,
      maxWorkers: scenario.maxWorkers,
      overheadMs: OVERHEAD_MS,
      ...extra,
    })
    traces.push(trace)
    const key = scenario.keys[0] as ModelKey
    oracle.push(
      oracleWall(
        trace.order.map((path) => byPath.get(path) as ModelFile),
        key,
        scenario.maxWorkers,
        OVERHEAD_MS,
      ),
    )
  }
  return { traces, oracle }
}

/** The model runs, made on first use and kept: a listing of this file runs none. */
const memo = new Map<string, Runs>()
function runs(name: 'a' | 'b' | 'c' | 'f' | 'session', rules: Rules): Runs {
  const id = `${name}:${rules}`
  let found = memo.get(id)
  if (found === undefined) {
    found =
      name === 'a'
        ? runsOf(scenarioA(), rules)
        : name === 'b'
          ? runsOf(scenarioB(0), rules)
          : name === 'c'
            ? runsOf(scenarioB(700), rules)
            : name === 'f'
              ? runsOf(scenarioF(), rules)
              : runsOf(scenarioA(), rules, { session: true })
    memo.set(id, found)
  }
  return found
}

function trace(of: Runs, run: number): ModelTrace {
  return of.traces[run] as ModelTrace
}

/** A1's band: [0.85, 1.15] x (R + C). */
function inBand(ms: number | undefined, readyMs: number, coldMs: number): boolean {
  const s = readyMs + coldMs
  return ms !== undefined && ms >= 0.85 * s && ms <= 1.15 * s
}

const WARM_LATE = [3, 4, 5] as const
/** Runs 2 to 5. */
const WARM_LATE_AND_2 = [2, ...WARM_LATE] as const

/** The longest warm time of `files`. */
function longestWarm(files: readonly ModelFile[]): number {
  return Math.max(...files.map((file) => file.warmMs))
}

/** The file warm run 1 promoted to learn its key's cold start: the first one in its order that is not a long one. */
function promotedWarm(of: Runs, files: readonly ModelFile[]): number {
  const first = trace(of, 1).order[0] as string
  return (files.find((file) => file.path === first) as ModelFile).warmMs
}

/** One table row per run, paired beside main, for the report. */
function table(name: string, paired: Runs, main: Runs): string {
  const lines = [
    `${name}: run | plan | spawns (ms) | S | wall | oracle || main: plan | spawns | S | wall`,
  ]
  for (let run = 0; run < RUNS; run++) {
    const row = (of: Runs): string => {
      const t = trace(of, run)
      return [
        JSON.stringify(Object.fromEntries(t.plan)),
        t.spawns.map((spawn) => Math.round(spawn.at)).join(','),
        JSON.stringify(Object.fromEntries(t.startCost)),
        Math.round(t.wall),
      ].join(' | ')
    }
    lines.push(
      `${run} | ${row(paired)} | ${Math.round(paired.oracle[run] as number)} || ${row(main)}`,
    )
  }
  return lines.join('\n')
}

describe('a per-worker cold start (a)', () => {
  it('a per-worker cold start: S settles at spawn plus cold start by the second warm run', () => {
    const paired = runs('a', 'paired')
    for (let run = 2; run < RUNS; run++) {
      expect(inBand(trace(paired, run).startCost.get('k1'), READY_MS, 700)).toBe(true)
    }
  })

  it('a per-worker cold start: from the third warm run every worker starts at once', () => {
    const paired = runs('a', 'paired')
    for (const run of WARM_LATE) {
      expect(trace(paired, run).spawns.filter((spawn) => spawn.at > 0)).toEqual([])
    }
  })

  it("a per-worker cold start: the wall is no longer than under main's rules", () => {
    const paired = runs('a', 'paired')
    const main = runs('a', 'main')
    for (const run of WARM_LATE) {
      expect(trace(paired, run).wall).toBeLessThanOrEqual(trace(main, run).wall)
    }
    // Information only, not asserted: how far each wall is from the best start-all schedule's
    // objective plus the list-scheduling granularity.
    const longest = longestWarm(scenarioA().files)
    const rows = WARM_LATE.map((run) => {
      const oracle = paired.oracle[run] as number
      const bound = oracle + Math.max(0.05 * oracle, 100) + longest + 1
      return `run ${run}: paired ${trace(paired, run).wall}, main ${trace(main, run).wall}, gap to the oracle bound ${trace(paired, run).wall - bound}`
    })
    console.log(`(information) ${rows.join('\n')}`)
  })
})

describe('long files, no cold start (b)', () => {
  it('long files, no cold start: S stays at spawn to ready', () => {
    const paired = runs('b', 'paired')
    for (let run = 1; run < RUNS; run++) {
      const s = trace(paired, run).startCost.get('k2') as number
      expect(s).toBeGreaterThanOrEqual(READY_MS - 1)
      expect(s).toBeLessThanOrEqual(READY_MS + 1)
    }
  })

  it("long files, no cold start: long files start no later than under main's rules, but for one bootstrap run", () => {
    const paired = runs('b', 'paired')
    const main = runs('b', 'main')
    const files = scenarioB(0).files
    const allowance = promotedWarm(paired, files) + 1
    for (let run = 1; run < RUNS; run++) {
      for (const long of longFiles('k2')) {
        const start = trace(paired, run).starts.get(long.path)?.start as number
        const mainStart = trace(main, run).starts.get(long.path)?.start as number
        expect(start).toBeLessThanOrEqual(mainStart + (run === 1 ? allowance : 0))
      }
    }
  })

  it("long files, no cold start: never fewer workers nor a longer wall than main's rules", () => {
    const paired = runs('b', 'paired')
    const main = runs('b', 'main')
    const allowance = promotedWarm(paired, scenarioB(0).files) + 1
    for (let run = 1; run < RUNS; run++) {
      expect(trace(paired, run).spawns.length).toBeGreaterThanOrEqual(
        trace(main, run).spawns.length,
      )
      expect(trace(paired, run).wall).toBeLessThanOrEqual(
        trace(main, run).wall + (run === 1 ? allowance : 0),
      )
    }
  })
})

describe('long files and a cold start (c)', () => {
  it('both: S settles and the wall stays within the objective', () => {
    const paired = runs('c', 'paired')
    for (let run = 2; run < RUNS; run++) {
      expect(inBand(trace(paired, run).startCost.get('k2'), READY_MS, 700)).toBe(true)
    }
    const longestShort = longestWarm(
      scenarioB(700).files.filter((file) => !file.path.startsWith('long')),
    )
    for (const run of WARM_LATE) {
      const oracle = paired.oracle[run] as number
      expect(trace(paired, run).wall).toBeLessThanOrEqual(
        oracle + Math.max(0.05 * oracle, 100) + longestShort + 1,
      )
    }
  })

  it("both: a long file starts later than under main's rules only when the run's wall is no longer than main's", () => {
    const paired = runs('c', 'paired')
    const main = runs('c', 'main')
    const rows: string[] = []
    for (let run = 1; run < RUNS; run++) {
      const wall = trace(paired, run).wall
      const mainWall = trace(main, run).wall
      for (const long of longFiles('k2')) {
        const start = trace(paired, run).starts.get(long.path)?.start as number
        const mainStart = trace(main, run).starts.get(long.path)?.start as number
        if (start > mainStart && wall > mainWall) {
          rows.push(
            `run ${run} ${long.path}: paired start ${start}, main start ${mainStart}, paired wall ${wall}, main wall ${mainWall}`,
          )
        }
      }
    }
    expect(rows).toEqual([])
  })
})

describe('files that wait on each other (d)', () => {
  it('files that wait on each other get a second worker by growth', () => {
    const state = emptyState()
    state.history.set('A.test.ts', { durationMs: 20, failed: false, tests: 1, at: 0, warmMs: 20 })
    state.history.set('B.test.ts', { durationMs: 10, failed: false, tests: 1, at: 0, warmMs: 10 })
    state.costs.set('kd', { whole: [], ready: [150], cold: [300] })
    const key: ModelKey = { keyId: 'kd', readyMs: 150, coldMs: 300 }
    const t = runModel(state, {
      rules: 'paired',
      keys: [key],
      files: [
        {
          path: 'A.test.ts',
          keyId: 'kd',
          warmMs: 20,
          sizeBytes: 1,
          blocksOn: { partner: 'B.test.ts', afterMs: 10 },
        },
        { path: 'B.test.ts', keyId: 'kd', warmMs: 10, sizeBytes: 1 },
      ],
      maxWorkers: 4,
      overheadMs: OVERHEAD_MS,
    })
    expect(t.plan.get('kd')).toBe(1)
    expect(t.starts.size).toBe(2)
    const sentA = t.starts.get('A.test.ts')?.start as number
    const second = t.spawns[1]?.at as number
    // C + expected A + S + 1 ms after A was sent.
    expect(second - sentA).toBeLessThanOrEqual(300 + 20 + 450 + 1)
  })
})

describe('the cold run (e)', () => {
  it('a cold run with no history starts the cap at once, where main ramps from two', () => {
    for (const name of ['a', 'b', 'c'] as const) {
      const scenario = name === 'a' ? scenarioA() : scenarioB(name === 'b' ? 0 : 700)
      const paired = trace(runs(name, 'paired'), 0)
      const main = trace(runs(name, 'main'), 0)
      const atOnce = Math.min(scenario.files.length, scenario.maxWorkers)
      expect(paired.spawns.filter((spawn) => spawn.at === 0)).toHaveLength(atOnce)
      expect(main.spawns.filter((spawn) => spawn.at === 0)).toHaveLength(2)
      expect(paired.wall).toBeLessThanOrEqual(main.wall)
    }
  })
})

describe('a cold run with two keys (f)', () => {
  it('leaves a worker for the key behind the first one’s long queue', () => {
    const keys: ModelKey[] = [
      { keyId: 'kA', readyMs: READY_MS, coldMs: 0 },
      { keyId: 'kB', readyMs: READY_MS, coldMs: 0 },
    ]
    const files = [
      ...shortFiles('kA', 'a', 20, 11, 500, 400, 600),
      ...shortFiles('kB', 'b', 5, 12, 500, 400, 600),
    ]
    const t = runModel(emptyState(), {
      rules: 'paired',
      keys,
      files,
      maxWorkers: 8,
      overheadMs: OVERHEAD_MS,
    })
    const atOnce = t.spawns.filter((spawn) => spawn.at === 0)
    expect(atOnce.filter((spawn) => spawn.keyId === 'kA')).toHaveLength(7)
    expect(atOnce.filter((spawn) => spawn.keyId === 'kB')).toHaveLength(1)
  })
})

describe('a full-width cold run (e)', () => {
  it('does not inflate the next plan with the first files’ cold start', () => {
    const scenario: Scenario = {
      keys: [{ keyId: 'k4', readyMs: 100, coldMs: 140 }],
      files: shortFiles('k4', 't', 10, 21, 10, 10, 10),
      maxWorkers: 4,
    }
    const state = emptyState()
    const base: ModelRun = {
      rules: 'paired',
      keys: scenario.keys,
      files: scenario.files,
      maxWorkers: scenario.maxWorkers,
      overheadMs: 0,
    }
    const cold = runModel(state, base)
    expect(cold.spawns).toHaveLength(4)
    const second = runModel(state, base)
    expect(second.plan.get('k4') as number).toBeLessThan(4)
  })
})

describe('two keys under one cap (f)', () => {
  it("two keys under one cap learn their own start costs (cap accounting only: the model frees a stopping worker's place at once)", () => {
    const paired = runs('f', 'paired')
    for (let run = 2; run < RUNS; run++) {
      const t = trace(paired, run)
      expect(inBand(t.startCost.get('k1'), READY_MS, 700)).toBe(true)
      const s2 = t.startCost.get('k2') as number
      expect(s2).toBeGreaterThanOrEqual(150)
      expect(s2).toBeLessThanOrEqual(175)
    }
    // Under the shared cap neither key is starved: each starts workers of its own every run.
    for (const t of paired.traces) {
      for (const keyId of ['k1', 'k2']) {
        expect(t.spawns.some((spawn) => spawn.keyId === keyId)).toBe(true)
      }
    }
  })
})

describe('a watch session (g)', () => {
  it("a watch session records each run's cold samples in that run", () => {
    const state = emptyState()
    const scenario = scenarioA()
    /** Every paired sample so far: each worker's first file over its own warm time is C exactly. */
    let paired = 0
    for (let run = 0; run < RUNS; run++) {
      const t = runModel(state, {
        rules: 'paired',
        keys: scenario.keys,
        files: scenario.files,
        maxWorkers: scenario.maxWorkers,
        overheadMs: OVERHEAD_MS,
        session: true,
      })
      const cold = t.samples.flatMap((sample) =>
        sample.coldMs === undefined ? [] : [sample.coldMs],
      )
      expect(cold).toEqual(cold.map(() => coldKey.coldMs))
      paired += cold.length
      // Recorded by the end of the run that measured them, the newest five kept.
      expect(state.costs.get('k1')?.cold ?? []).toEqual(
        Array.from({ length: Math.min(paired, 5) }, () => coldKey.coldMs),
      )
      if (run >= 2) expect(inBand(t.startCost.get('k1'), READY_MS, 700)).toBe(true)
    }
    expect(paired).toBeGreaterThan(0)
  })

  it('a session’s runs start two workers, not the cap, even for the first run', () => {
    const state = emptyState()
    const scenario = scenarioA()
    for (let run = 0; run < 3; run++) {
      const t = runModel(state, {
        rules: 'paired',
        keys: scenario.keys,
        files: scenario.files.slice(0, 9),
        maxWorkers: scenario.maxWorkers,
        overheadMs: OVERHEAD_MS,
        session: true,
      })
      if (run > 0) expect(t.spawns.filter((spawn) => spawn.at === 0).length).toBe(0)
      else expect(t.spawns.filter((spawn) => spawn.at === 0)).toHaveLength(2)
    }
  })
})

describe('runs that teach nothing (h)', () => {
  /** (a)'s state after one cold and one warm run, so every file has a history. */
  function warmed() {
    const state = emptyState()
    const scenario = scenarioA()
    const base: ModelRun = {
      rules: 'paired',
      keys: scenario.keys,
      files: scenario.files,
      maxWorkers: scenario.maxWorkers,
      overheadMs: OVERHEAD_MS,
    }
    runModel(state, base)
    runModel(state, base)
    return { state, base }
  }

  it('inline, -t, failed and aborted files give no sample and no warm time', () => {
    {
      const { state, base } = warmed()
      const warmBefore = new Map([...state.history].map(([path, h]) => [path, h.warmMs]))
      const t = runModel(state, { ...base, inline: true })
      expect(t.samples).toEqual([])
      for (const [path, h] of state.history) expect(h.warmMs).toBe(warmBefore.get(path))
    }
    {
      const { state, base } = warmed()
      const warmBefore = new Map([...state.history].map(([path, h]) => [path, h.warmMs]))
      const t = runModel(state, { ...base, partial: true })
      expect(t.samples.every((sample) => sample.coldMs === undefined)).toBe(true)
      for (const [path, h] of state.history) expect(h.warmMs).toBe(warmBefore.get(path))
    }
    {
      const { state, base } = warmed()
      const failing = new Set(base.files.map((file) => file.path))
      const warmBefore = new Map([...state.history].map(([path, h]) => [path, h.warmMs]))
      const t = runModel(state, { ...base, failing })
      expect(t.samples.every((sample) => sample.coldMs === undefined)).toBe(true)
      for (const [path, h] of state.history) expect(h.warmMs).toBe(warmBefore.get(path))
    }
    {
      const { state, base } = warmed()
      const warmBefore = new Map([...state.history].map(([path, h]) => [path, h.warmMs]))
      // Every planned worker is on its first file (ready at 150, a cold start of 700) at 400.
      const t = runModel(state, { ...base, abortAtMs: 400 })
      expect(t.samples).toEqual([])
      for (const [path, h] of state.history) expect(h.warmMs).toBe(warmBefore.get(path))
    }
  })
})

describe("main's rules (calibration)", () => {
  it("main's rules reproduce the evidence", () => {
    // main's frozen rules (the start cost and growth of cb2bef03) on scenario (a), run by run: S
    // falls back to about R once a planned worker's first file runs under its last duration, and
    // a late worker is spawned by growth in every warm run.
    const main = runs('a', 'main')
    const zeros = (n: number): number[] => Array.from({ length: n }, () => 0)
    expect(main.traces.map((t) => t.startCost.get('k1'))).toEqual([150, 851, 151, 151, 151, 151])
    expect(main.traces.map((t) => t.spawns.map((spawn) => spawn.at))).toEqual([
      [0, 0, 301, 602, 878, 1028, 1178],
      [...zeros(8), 301, 451, 601, 751],
      ...WARM_LATE_AND_2.map(() => [...zeros(11), 301]),
    ])
    for (const name of ['a', 'b', 'c', 'f'] as const) {
      console.log(table(name, runs(name, 'paired'), runs(name, 'main')))
    }
  })
})
