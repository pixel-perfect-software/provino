// `process.env.JEST_WORKER_ID` under `provino jest`, held to what Jest 30.5.2 recorded on the same
// trees (`env/worker-id-*`): jest-runner sets it to '1' when the run is in band, and jest-worker
// gives each worker process its 1-based slot. Each recorded test's title holds what its file saw,
// so equal titles and statuses are equal observations (a pool's title says the number is a whole
// number from 1 to the worker count, not which file got which worker).
import { describe, expect, it } from 'provino'
import { provinoRun, sorted } from './live-jest.ts'
import { loadFixture, materialize, recordedStatuses } from './recorded.ts'

describe('JEST_WORKER_ID under provino jest, against Jest 30.5.2', () => {
  for (const [id, title, args] of [
    ['env/worker-id-in-band', 'a run in band gives every file "1"', ['--runInBand']],
    ['env/worker-id-pool', "a pool gives each file its worker's 1-based number", []],
  ] as const) {
    it(`${id}: ${title}`, async () => {
      const fixture = await loadFixture(id)
      const project = await materialize(fixture)
      try {
        const run = await provinoRun(project.root, { args })
        const recorded = recordedStatuses(fixture.golden)
        expect(recorded.size).toBeGreaterThan(0)
        expect(sorted(run.statuses), run.stderr).toEqual(sorted(recorded))
        expect(run.code, run.stderr).toBe(fixture.golden.observed?.exitCode)
      } finally {
        await project.dispose()
      }
    })
  }
})
