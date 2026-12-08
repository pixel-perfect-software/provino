// T9.2: each transport kind against real workers. 1,000 run/fileDone round trips per kind, the
// `ready` → `start` handshake and its timeout, Track 9's shutdown, and stdio piped with
// `end: false`.
import assert from 'node:assert/strict'
import { ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  connectWorker,
  OrchestratorError,
  transportFor,
  type WorkerConnection,
} from '@provino/orchestrator'
import type { PoolKind, Transport, WorkerExit, WorkerInit } from '@provino/types'
import { describe, expect, it } from 'provino'
import {
  Collect,
  fixture,
  forceKilled,
  initFor,
  isRunning,
  job,
  KINDS,
  methods,
} from './support.ts'

async function start(
  kind: PoolKind,
  entry: string,
  options: { readonly teardownTimeoutMs?: number; readonly startTimeoutMs?: number } = {},
): Promise<{ transport: Transport; connection: WorkerConnection; stderr: Collect }> {
  const stderr = new Collect()
  const transport = await transportFor(kind, { entry: fixture(entry), stderr, ...options }).create(
    initFor(kind),
  )
  return {
    transport,
    connection: connectWorker(transport, { methods, onEvents: () => {} }),
    stderr,
  }
}

/** Runs a fixture as a coordinator process of its own; its exit code and what it printed. */
async function runChild(
  nodeFlags: readonly string[],
  name: string,
  args: readonly string[] = [],
): Promise<{ code: number | null; stdout: string }> {
  const child = spawn(
    process.execPath,
    [...process.execArgv, ...nodeFlags, fileURLToPath(fixture(name)), ...args],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let stdout = ''
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString()
  })
  child.stderr.resume()
  const [code] = (await once(child, 'exit')) as [number | null]
  return { code, stdout }
}

for (const kind of KINDS) {
  describe(`${kind} transport`, () => {
    it('round-trips 1,000 run/fileDone pairs', async () => {
      const { transport, connection } = await start(kind, 'echo-worker.ts')
      try {
        for (let i = 0; i < 1000; i++) {
          const done = await connection.run(job(`file-${i}`))
          assert.equal(done.seq, i)
          assert.equal(done.leakedHandles, 0)
          assert.ok(done.memoryBytes > 0)
        }
      } finally {
        await transport.terminate(false)
      }
      assert.deepEqual(await connection.exited, { type: 'exit', code: 0 })
    })

    it('stops gracefully: `stopped` arrives, then exit code 0', async () => {
      const { transport, connection } = await start(kind, 'echo-worker.ts')
      const seen: string[] = []
      transport.onMessage((message) => seen.push(message.t))
      await connection.run(job('a'))
      await transport.terminate(false)
      assert.deepEqual(seen.at(-1), 'stopped')
      assert.deepEqual(await connection.exited, { type: 'exit', code: 0 })
      // A listener added after the exit hears it at once.
      let late: WorkerExit | undefined
      transport.onExit((exit) => {
        late = exit
      })
      assert.deepEqual(late, { type: 'exit', code: 0 })
      await assert.rejects(connection.run(job('b')), { code: 'ORCH_WORKER_EXITED' })
    })

    it('times out a worker that never says ready, and kills it', async () => {
      const stderr = new Collect()
      const error = await transportFor(kind, {
        entry: fixture('silent-worker.ts'),
        stderr,
        startTimeoutMs: 100,
      })
        .create(initFor(kind))
        .then(
          () => assert.fail('expected the start to time out'),
          (e: unknown) => e,
        )
      assert.ok(error instanceof OrchestratorError)
      assert.equal(error.code, 'ORCH_WORKER_START_TIMEOUT')
      assert.deepEqual(error.exit, { type: 'timeout', phase: 'start', limitMs: 100 })
    })
  })
}

for (const kind of ['forks', 'threads'] as const) {
  describe(`${kind} transport, killing`, () => {
    it('reports a worker that exits before ready', async () => {
      await assert.rejects(
        transportFor(kind, { entry: fixture('early-exit-worker.ts') }).create(initFor(kind)),
        (error: unknown) => {
          assert.ok(error instanceof OrchestratorError)
          assert.equal(error.code, 'ORCH_WORKER_EXITED')
          assert.deepEqual(error.exit, { type: 'exit', code: 5 })
          return true
        },
      )
    })

    it('kills a worker that ignores stop after the teardown timeout, as a stop timeout', async () => {
      const { transport, connection } = await start(kind, 'hang-worker.ts', {
        teardownTimeoutMs: 50,
      })
      const running = connection.run(job('forever'))
      await transport.terminate(false)
      // It never answered its stop, and its link was still open at the deadline.
      const timedOut: WorkerExit = {
        type: 'timeout',
        phase: 'stop',
        limitMs: 50,
        stop: { stopped: false, linkClosed: false },
      }
      assert.deepEqual(await connection.exited, timedOut)
      await assert.rejects(running, (error: unknown) => {
        assert.ok(error instanceof OrchestratorError)
        assert.equal(error.code, 'ORCH_WORKER_EXITED')
        assert.deepEqual(error.exit, timedOut)
        return true
      })
    })

    it('force-kills at once', async () => {
      const { transport, connection } = await start(kind, 'hang-worker.ts')
      void connection.run(job('forever')).catch(() => {})
      await transport.terminate(true)
      assert.deepEqual(await connection.exited, forceKilled(kind))
    })

    it('reports a force kill for a file past its deadline as that timeout, with its limit', async () => {
      const { transport, connection } = await start(kind, 'hang-worker.ts')
      const running = connection.run(job('forever'))
      await transport.terminate(true, { phase: 'file', limitMs: 40 })
      const timedOut: WorkerExit = { type: 'timeout', phase: 'file', limitMs: 40 }
      assert.deepEqual(await connection.exited, timedOut)
      await assert.rejects(running, (error: unknown) => {
        assert.ok(error instanceof OrchestratorError)
        assert.deepEqual(error.exit, timedOut)
        return true
      })
    })

    it('pipes the worker’s own stdout and stderr without ending the sinks', async () => {
      const stdout = new Collect()
      const stderr = new Collect()
      const transport = await transportFor(kind, {
        entry: fixture('noisy-worker.ts'),
        stdout,
        stderr,
      }).create(initFor(kind))
      await transport.terminate(false)
      assert.match(stdout.text, /raw stdout before start/)
      assert.match(stderr.text, /raw stderr before start/)
      assert.equal(stdout.writableEnded, false)
      assert.equal(stderr.writableEnded, false)
    })
  })
}

describe('forks transport, a grandchild that holds the stderr pipe', () => {
  it('reports a clean exit at once, not after the grace a held pipe would cost', async () => {
    const pidFile = join(tmpdir(), `provino-grandchild-${process.pid}`)
    const { transport, connection } = await start('forks', 'grandchild-worker.ts')
    const grandchild = Number(readFileSync(pidFile, 'utf8'))
    try {
      const started = performance.now()
      await transport.terminate(false)
      assert.deepEqual(await connection.exited, { type: 'exit', code: 0 })
      // Waiting for the pipe would cost the transport's 1 s grace (`DISCONNECT_GRACE_MS`).
      assert.ok(performance.now() - started < 1000, 'the exit did not wait for the pipe to close')
      assert.equal(isRunning(grandchild), true, 'the grandchild still holds the pipe')
    } finally {
      process.kill(grandchild, 'SIGKILL')
      await rm(pidFile, { force: true })
    }
  })
})

describe('forks transport, escalation', () => {
  it('sends SIGKILL 500 ms after a SIGTERM the worker ignores', async () => {
    const { transport, connection } = await start('forks', 'stubborn-worker.ts', {
      teardownTimeoutMs: 50,
    })
    void connection.run(job('forever')).catch(() => {})
    const signals: string[] = []
    const kill = ChildProcess.prototype.kill
    // Watch which signals the transport sends, without changing what they do.
    ChildProcess.prototype.kill = function (this: ChildProcess, signal?: NodeJS.Signals | number) {
      if (this.pid === transport.pid) signals.push(String(signal))
      return kill.call(this, signal)
    }
    try {
      await transport.terminate(false)
    } finally {
      ChildProcess.prototype.kill = kill
    }
    assert.deepEqual(await connection.exited, {
      type: 'timeout',
      phase: 'stop',
      limitMs: 50,
      stop: { stopped: false, linkClosed: false },
    })
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL'])
  })
})

for (const kind of KINDS) {
  describe(`${kind} transport, a bad start`, () => {
    it('refuses an init that can’t cross to the worker, without leaving one running', async () => {
      const init = {
        ...initFor(kind),
        provided: { fn: () => 1 } as unknown as WorkerInit['provided'],
      }
      await assert.rejects(transportFor(kind, { entry: fixture('echo-worker.ts') }).create(init), {
        code: 'ORCH_BAD_INIT',
      })
    })
  })
}

for (const kind of ['forks', 'threads'] as const) {
  describe(`${kind} transport, output`, () => {
    it('prints an error the entry throws as it loads to the stderr sink', async () => {
      const stderr = new Collect()
      await assert.rejects(
        transportFor(kind, { entry: fixture('throwing-entry.ts'), stderr }).create(initFor(kind)),
        { code: 'ORCH_WORKER_EXITED' },
      )
      assert.match(stderr.text, /boom from the entry module/)
    })

    it('copies worker output into the sinks without adding listeners to them', async () => {
      const stdout = new Collect()
      const stderr = new Collect()
      const before = stdout.eventNames().length + stderr.eventNames().length
      const transport = await transportFor(kind, {
        entry: fixture('echo-worker.ts'),
        stdout,
        stderr,
      }).create(initFor(kind))
      assert.equal(stdout.eventNames().length + stderr.eventNames().length, before)
      await transport.terminate(false)
    })
  })
}

// A thread refuses V8 and process-wide flags in an explicit `execArgv` (Node's `node_worker.cc`),
// the coordinator's own included, though they already apply to the whole process.
describe("threads transport, the coordinator's own flags", () => {
  async function coordinator(
    nodeFlags: readonly string[],
    configFlag?: string,
  ): Promise<{ result: string; threadExecArgv?: string[] }> {
    const { code, stdout } = await runChild(
      nodeFlags,
      'threads-exec-argv.ts',
      configFlag === undefined ? [] : [configFlag],
    )
    expect(code).toBe(0)
    return JSON.parse(stdout.trim()) as { result: string; threadExecArgv?: string[] }
  }

  it('starts a thread with the config’s flags when the coordinator runs with a V8 flag', async () => {
    const ran = await coordinator(['--stack-trace-limit=50'])
    expect(ran.result).toBe('started')
    expect(ran.threadExecArgv).toContain('--conditions=provino-exec-test')
    expect(ran.threadExecArgv).not.toContain('--stack-trace-limit=50')
  })

  it('keeps the config’s flags when the refused flag takes its value as a second token', async () => {
    const ran = await coordinator(['--title', 'provino-coord'])
    expect(ran.result).toBe('started')
    expect(ran.threadExecArgv).toContain('--conditions=provino-exec-test')
    expect(ran.threadExecArgv).not.toContain('provino-coord')
  })

  it('still refuses a flag of the config’s own that a thread refuses', async () => {
    expect(await coordinator([], '--stack-trace-limit=50')).toEqual({
      result: 'ERR_WORKER_INVALID_EXEC_ARGV',
    })
  })
})

describe('inline transport', () => {
  it('refuses an entry without a default-exported function', async () => {
    await assert.rejects(
      transportFor('inline', { entry: fixture('../support.ts') }).create(initFor('inline')),
      { code: 'ORCH_BAD_ENTRY' },
    )
  })

  it('reports a main that throws as exit code 1, after printing it', async () => {
    const stderr = new Collect()
    await assert.rejects(
      transportFor('inline', { entry: fixture('throwing-main.ts'), stderr }).create(
        initFor('inline'),
      ),
      (error: unknown) => {
        assert.ok(error instanceof OrchestratorError)
        assert.equal(error.code, 'ORCH_WORKER_EXITED')
        assert.deepEqual(error.exit, { type: 'exit', code: 1 })
        return true
      },
    )
    assert.match(stderr.text, /boom from the main/)
  })

  // The worker has ended once its main has settled and its link has closed. `startWorker` settles
  // after the runner's best-effort `stop`, so a kill is not reported before that teardown is done,
  // and the next inline worker in this process boots after it.
  it('reports a killed worker only after its runner.stop has finished, even one that awaits a macrotask', async () => {
    const steps: string[] = []
    Reflect.set(globalThis, '__steps', steps)
    try {
      for (const workerId of [1, 2]) {
        const transport = await transportFor('inline', {
          entry: fixture('slow-stop-worker.ts'),
        }).create(initFor('inline', workerId))
        const connection = connectWorker(transport, { methods, onEvents: () => {} })
        // A round trip: the worker's `start` has run once its `fileDone` is back.
        await connection.run(job(`file-${workerId}`))
        await transport.terminate(true)
        assert.deepEqual(await connection.exited, { type: 'exit', code: 0 })
        // The exit is not reported before the stop has ended.
        assert.equal(steps.at(-1), `stopped ${workerId}`)
      }
    } finally {
      Reflect.deleteProperty(globalThis, '__steps')
    }
    assert.deepEqual(steps, ['start 1', 'stop 1', 'stopped 1', 'start 2', 'stop 2', 'stopped 2'])
  })

  it('reports a graceful stop as exit code 0 once the stop has finished', async () => {
    const steps: string[] = []
    Reflect.set(globalThis, '__steps', steps)
    try {
      const transport = await transportFor('inline', {
        entry: fixture('slow-stop-worker.ts'),
      }).create(initFor('inline'))
      const connection = connectWorker(transport, { methods, onEvents: () => {} })
      await transport.terminate(false)
      assert.deepEqual(await connection.exited, { type: 'exit', code: 0 })
      assert.deepEqual(steps, ['start 1', 'stop 1', 'stopped 1'])
    } finally {
      Reflect.deleteProperty(globalThis, '__steps')
    }
  })

  // A file that can't be cancelled (T5.12) holds the best-effort stop behind it, so the worker's
  // main never settles; the wait for it is bounded by the teardown timeout.
  it('stops waiting for a worker that cannot end after the teardown timeout, and reports it as it is', {
    timeout: 10_000,
  }, async () => {
    const { transport, connection } = await start('inline', 'hang-worker.ts', {
      teardownTimeoutMs: 50,
    })
    void connection.run(job('forever')).catch(() => {})
    await transport.terminate(true)
    assert.deepEqual(await connection.exited, { type: 'exit', code: 0 })
  })

  // The coordinator's end closes at once; the worker's end hears it in a `close` event that comes
  // after. A bound shorter than that event's delivery reported the exit before the worker heard it,
  // so the next inline worker could boot beside slots not yet marked stopped (`abandon`). Many
  // workers with a bound of 0, since the race is lost only now and then on a given Node.
  it('reports a worker gone only once its own end has heard the link close, whatever the bound', async () => {
    const noted = globalThis as typeof globalThis & { __heardClose?: number }
    try {
      for (let index = 0; index < 100; index++) {
        noted.__heardClose = 0
        const { transport, connection } = await start('inline', 'heard-close-worker.ts', {
          teardownTimeoutMs: 0,
        })
        void connection.run(job('forever')).catch(() => {})
        await transport.terminate(true)
        assert.equal(noted.__heardClose, 1, `worker ${index} was reported gone before it heard`)
      }
    } finally {
      Reflect.deleteProperty(noted, '__heardClose')
    }
  })

  // Inside this test runner something else keeps the event loop alive; a real coordinator may have
  // nothing. The stuck worker holds no handle, so only the bound's own timer can: unref'd, the loop
  // drained and `terminate` never resolved (exit 13, "unsettled top-level await").
  it('keeps a process with nothing else alive until a stuck worker is reported', {
    timeout: 20_000,
  }, async () => {
    const { code, stdout } = await runChild([], 'terminate-hung-inline.ts')
    assert.equal(code, 0)
    assert.match(stdout, /terminated \{"type":"exit","code":0\}/)
  })
})
