// #247: a worker whose stop runs out its teardown timeout. One that answered `stopped` (every file
// it took has reported) but whose process then doesn't exit is killed and reported as a warning,
// and the run's result is its tests'. One that never answered still fails the run, and the error
// says how far the stop got. Real forked workers with a short teardown timeout; every pid is checked
// gone afterwards (`run` in `support.ts`).
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { exitCodeFor } from '@provino/orchestrator'
import { afterAll, describe, it } from 'provino'
import { fixture, run, runtimeProject, trackedProjects } from './support.ts'

const makeProject = trackedProjects(afterAll)

const passing = [`test('passes', () => {})`, ''].join('\n')

/**
 * Short enough to keep the test quick, and long enough for a loaded runner to answer the stop
 * (one took at most 0.4 s under heavy load while #247 was investigated).
 */
const TEARDOWN_TIMEOUT_MS = 3000

describe('a worker that runs out its teardown timeout', () => {
  it('answered its stop but did not exit: it is killed, the run passes, and a warning names the phase', async () => {
    const made = await makeProject({ 'a.test.js': passing })
    const project = runtimeProject(made.dir)
    const { summary, stderr, pids } = await run(project, {
      entry: fixture('hung-exit-worker.ts'),
      pool: { kind: 'forks', maxWorkers: 1, teardownTimeoutMs: TEARDOWN_TIMEOUT_MS },
    })
    assert.equal(pids.length, 1, 'one worker ran, and it is gone')
    assert.deepEqual(summary.unhandled, [])
    assert.equal(summary.reason, 'passed')
    assert.equal(exitCodeFor(summary, { policy: project.policy }), 0)
    assert.match(
      stderr.text,
      new RegExp(
        `Provino: warning: Worker 1 .*timed out during stop \\(${TEARDOWN_TIMEOUT_MS} ms; stop sent, stopped received, link closed, process not exited\\)`,
      ),
    )
  })

  it('answered its stop but did not exit, with an outside V8 coverage collector on: the exit is data to wait for, so the run fails', async () => {
    const made = await makeProject({ 'a.test.js': passing })
    const project = runtimeProject(made.dir)
    const { summary, stderr, pids } = await run(project, {
      entry: fixture('hung-exit-worker.ts'),
      pool: {
        kind: 'forks',
        maxWorkers: 1,
        teardownTimeoutMs: TEARDOWN_TIMEOUT_MS,
        workerEnv: { NODE_V8_COVERAGE: join(made.dir, 'v8-coverage') },
      },
    })
    assert.equal(pids.length, 1, 'one worker ran, and it is gone')
    assert.equal(summary.reason, 'failed')
    assert.equal(summary.unhandled.length, 1)
    assert.match(
      summary.unhandled[0]?.message ?? '',
      new RegExp(
        `Worker 1 exited while it ran no file \\(timed out during stop \\(${TEARDOWN_TIMEOUT_MS} ms; stop sent, stopped received, link closed, process not exited\\)\\)`,
      ),
    )
    // Provino's own warning only: on Node 22 the worker also prints Node's type-stripping
    // ExperimentalWarning to the same stream.
    assert.doesNotMatch(stderr.text, /Provino: warning/)
  })

  it('never answered its stop: the run fails, and the error says the stop was sent and not answered', async () => {
    const made = await makeProject({ 'a.test.js': passing })
    const project = runtimeProject(made.dir)
    const { summary, pids } = await run(project, {
      entry: fixture('stuck-stop-worker.ts'),
      pool: { kind: 'forks', maxWorkers: 1, teardownTimeoutMs: TEARDOWN_TIMEOUT_MS },
    })
    assert.equal(pids.length, 1, 'one worker ran, and it is gone')
    assert.equal(summary.reason, 'failed')
    assert.notEqual(exitCodeFor(summary, { policy: project.policy }), 0)
    assert.equal(summary.unhandled.length, 1)
    assert.match(
      summary.unhandled[0]?.message ?? '',
      new RegExp(
        `Worker 1 exited while it ran no file \\(timed out during stop \\(${TEARDOWN_TIMEOUT_MS} ms; stop sent, stopped not received\\)\\)`,
      ),
    )
  })
})
