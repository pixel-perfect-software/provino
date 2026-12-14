import { promisify } from 'node:util'
import { describe, expect, it } from 'provino'
import {
  eventLines,
  type FloorEvent,
  headerLine,
  installFloorProbe,
  installFromEnv,
} from './probe.ts'

const ROOT = '/work/tree'
const INSIDE = `Error\n    at test (${ROOT}/src/a.test.ts:3:5)\n    at run (/work/tree/node_modules/jest/run.js:1:1)`
const LIBRARY = 'Error\n    at tick (/work/tree/node_modules/lib/index.js:9:9)'
const RUNNER = 'Error\n    at wait (/elsewhere/runner.js:9:9)'

type Callback = (...args: unknown[]) => unknown

// Fakes that store the callback they are given, so a test fires it itself.
function fakes() {
  const clock = { now: 1000 }
  const scheduled: { callback: Callback; delay: unknown; repeating: boolean }[] = []
  const fakeTimer = (repeating: boolean) => (callback: Callback, delay?: unknown) => {
    scheduled.push({ callback, delay, repeating })
    return scheduled.length
  }
  const globals: Record<string, unknown> = {
    setTimeout: fakeTimer(false),
    setInterval: fakeTimer(true),
    clearTimeout: () => undefined,
  }
  const timers: Record<string, unknown> = {
    setTimeout: fakeTimer(false),
    setInterval: fakeTimer(true),
  }
  const settle: { resolve: () => void; reject: () => void }[] = []
  const timersPromises: Record<string, unknown> = {
    setTimeout: () =>
      new Promise<void>((resolve, reject) => {
        settle.push({ resolve, reject })
      }),
    setInterval: async function* () {
      yield 'a'
      yield 'b'
    },
  }
  const exits: Record<string, () => void> = {}
  const childProcess: Record<string, unknown> = {
    spawn: () => ({
      once: (event: string, listener: () => void) => {
        exits[event] = listener
      },
    }),
    fork: () => ({ once: () => undefined }),
    exec: Object.assign(() => ({ once: () => undefined }), {
      [promisify.custom]: () =>
        new Promise<void>((resolve) => settle.push({ resolve, reject: resolve })),
    }),
    execFile: () => ({ once: () => undefined }),
    spawnSync: () => 'done',
    execSync: () => {
      throw new Error('exit 1')
    },
    execFileSync: () => 'ok',
  }
  return {
    clock,
    scheduled,
    globals,
    timers,
    timersPromises,
    childProcess,
    exits,
    settle,
  }
}

function install(stack: () => string, kit = fakes()) {
  const probe = installFloorProbe({
    targets: kit,
    now: () => kit.clock.now,
    roots: [ROOT],
    stack,
  })
  return { ...kit, ...probe }
}

const lengthOf = (events: readonly FloorEvent[]): number[] =>
  events.map((event) => event.end - event.start)

describe('installFloorProbe', () => {
  it('records a fired timer from its schedule to its fire, and a cleared one not at all', () => {
    const kit = install(() => INSIDE)
    const setTimer = kit.globals.setTimeout as Callback
    setTimer(() => undefined, 100)
    setTimer(() => undefined, 100)
    kit.clock.now = 1040
    // The first fires early (the wait is the time it really took), the second never fires.
    kit.scheduled[0]?.callback()
    expect(kit.events).toEqual([{ kind: 'timer', origin: 1000, start: 1000, end: 1040 }])
  })

  it('never records longer than the delay, and coerces a bad delay to 1 ms', () => {
    const kit = install(() => INSIDE)
    const setTimer = kit.timers.setTimeout as Callback
    setTimer(() => undefined, 50)
    setTimer(() => undefined, Number.NaN)
    setTimer(() => undefined, 0)
    setTimer(() => undefined, 2 ** 31)
    kit.clock.now = 5000
    for (const entry of kit.scheduled) entry.callback()
    expect(lengthOf(kit.events)).toEqual([50, 1, 1, 1])
  })

  it('records an interval once per fire, from the previous fire', () => {
    const kit = install(() => INSIDE)
    ;(kit.globals.setInterval as Callback)(() => undefined, 100)
    kit.clock.now = 1100
    kit.scheduled[0]?.callback()
    kit.clock.now = 1350
    kit.scheduled[0]?.callback()
    expect(kit.events).toEqual([
      { kind: 'timer', origin: 1000, start: 1000, end: 1100 },
      // Every fire of an interval carries the time of the `setInterval` call itself.
      { kind: 'timer', origin: 1000, start: 1100, end: 1200 },
    ])
  })

  it('passes the arguments and the return value of the original through', () => {
    const kit = install(() => INSIDE)
    const seen: unknown[] = []
    const id = (kit.globals.setTimeout as Callback)(
      (...args: unknown[]) => seen.push(args),
      10,
      'x',
      'y',
    )
    expect(id).toBe(1)
    kit.scheduled[0]?.callback('x', 'y')
    expect(seen).toEqual([['x', 'y']])
    // A call that is not a function callback is the original's to judge.
    expect((kit.globals.setTimeout as Callback)('not a function' as never, 1)).toBe(2)
    expect(kit.events.length).toBe(1)
  })

  it('keeps util.promisify working on the wrapped timers, through the wrapped promise versions', async () => {
    const kit = install(() => INSIDE)
    const promised = (kit.globals.setTimeout as unknown as Record<symbol, unknown>)[
      promisify.custom
    ]
    expect(promised).toBe(kit.timersPromises.setTimeout)
    const wait = (kit.timersPromises.setTimeout as Callback)(25) as Promise<void>
    kit.clock.now = 1025
    kit.settle[0]?.resolve()
    await wait
    expect(kit.events).toEqual([{ kind: 'timer', origin: 1000, start: 1000, end: 1025 }])
  })

  it('records nothing when a timers/promises wait is rejected (an abort)', async () => {
    const kit = install(() => INSIDE)
    const wait = (kit.timersPromises.setTimeout as Callback)(25) as Promise<void>
    kit.settle[0]?.reject()
    await wait.catch(() => undefined)
    expect(kit.events).toEqual([])
  })

  it('records each value of a timers/promises interval', async () => {
    const kit = install(() => INSIDE)
    const values: unknown[] = []
    const iterator = (kit.timersPromises.setInterval as Callback)(100) as AsyncIterable<unknown>
    for await (const value of iterator) {
      values.push(value)
      kit.clock.now += 60
    }
    expect(values).toEqual(['a', 'b'])
    expect(lengthOf(kit.events)).toEqual([0, 60])
  })

  it('records an async child from the call to its exit, and a sync one even when it throws', () => {
    const kit = install(() => INSIDE)
    ;(kit.childProcess.spawn as Callback)('node')
    kit.clock.now = 1300
    kit.exits.exit?.()
    expect(kit.events).toEqual([{ kind: 'child', origin: 1000, start: 1000, end: 1300 }])
    expect((kit.childProcess.spawnSync as Callback)('node')).toBe('done')
    expect(() => (kit.childProcess.execSync as Callback)('false')).toThrow('exit 1')
    expect((kit.childProcess.execFileSync as Callback)('node')).toBe('ok')
    expect(kit.events.filter((event) => event.kind === 'child').length).toBe(4)
  })

  it('wraps the promisified exec', async () => {
    const kit = install(() => INSIDE)
    const exec = kit.childProcess.exec as unknown as Record<symbol, Callback>
    const done = exec[promisify.custom]?.('echo') as Promise<void>
    kit.clock.now = 1075
    kit.settle[0]?.resolve()
    await done
    expect(kit.events).toEqual([{ kind: 'child', origin: 1000, start: 1000, end: 1075 }])
  })

  it('records only calls whose stack has a frame under a root and not under node_modules', () => {
    for (const [stack, counted] of [
      [INSIDE, true],
      [LIBRARY, false],
      [RUNNER, false],
      [`Error\n    at test (file://${ROOT}/src/a.test.ts:3:5)`, true],
      [`Error\n    at ${ROOT}/src/a.test.ts:3:5`, true],
      ['Error\n    at test (/work/tree-other/src/a.test.ts:3:5)', false],
    ] as const) {
      const kit = install(() => stack)
      ;(kit.globals.setTimeout as Callback)(() => undefined, 10)
      kit.scheduled[0]?.callback()
      expect(kit.events.length, stack).toBe(counted ? 1 : 0)
    }
  })

  it('does not count a wrapper reached from inside another wrapped call twice', () => {
    const kit = fakes()
    const inner = kit.childProcess.spawnSync as Callback
    kit.childProcess.execSync = () => inner('node')
    const probe = install(() => INSIDE, kit)
    ;(kit.childProcess.execSync as Callback)('node')
    expect(probe.events.length).toBe(1)
  })
})

describe('installFromEnv', () => {
  it('does not install without an output directory', () => {
    const env: NodeJS.ProcessEnv = {}
    expect(installFromEnv(env, 1)).toBeUndefined()
    expect(env.PROVINO_BENCH_FLOOR_OWNER).toBeUndefined()
  })

  it('does not install when another process already owns the probe', () => {
    const env: NodeJS.ProcessEnv = {
      PROVINO_BENCH_FLOOR_OUT: '/out',
      PROVINO_BENCH_FLOOR_OWNER: '41',
    }
    expect(installFromEnv(env, 42)).toBeUndefined()
    expect(env.PROVINO_BENCH_FLOOR_OWNER).toBe('41')
  })
})

describe('headerLine', () => {
  it('is one JSON line naming the probe and the process that loaded it', () => {
    expect(headerLine(42)).toBe('{"probe":1,"pid":42}\n')
  })
})

describe('eventLines', () => {
  it('writes one JSON line per event, and nothing for none', () => {
    expect(eventLines([])).toBe('')
    expect(
      eventLines([
        { kind: 'timer', origin: 0, start: 1, end: 2 },
        { kind: 'child', origin: 3, start: 3, end: 4 },
      ]),
    ).toBe('{"k":"t","o":0,"s":1,"e":2}\n{"k":"c","o":3,"s":3,"e":4}\n')
  })
})
