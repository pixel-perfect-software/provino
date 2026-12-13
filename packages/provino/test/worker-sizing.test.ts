// D301: the pool starts only the workers a run's predicted work needs, with --maxWorkers the cap.
// One project of twenty tiny files at --maxWorkers=8: the first run has no history and ramps from
// two, which tiny files never outgrow; the second plans from the file times and the start cost the first recorded, and starts fewer than
// eight worker processes. Every test passes both times.
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'provino'
import { notedPids, noting, spawnCli, trackedProjects } from './support.ts'

const makeProject = trackedProjects()

describe('provino run: workers sized to the work', () => {
  it('twenty tiny files at --maxWorkers=8 start fewer than eight workers once the run has history', async () => {
    const project = await makeProject((dir) =>
      Object.fromEntries(
        Array.from({ length: 20 }, (_, n) => [
          `tests/f${n + 1}.test.js`,
          noting(`f${n + 1}`, join(dir, 'pids')),
        ]),
      ),
    )
    const args = ['run', '--config', project.config, '--pool', 'forks', '--maxWorkers', '8']
    const pidsOfRun = async (): Promise<ReadonlySet<number>> => {
      await rm(project.path('pids'), { force: true })
      const ended = await spawnCli(args, { cwd: project.dir })
      assert.equal(ended.code, 0, ended.stderr)
      const pids = await notedPids(project.path('pids'))
      assert.equal(pids.length, 20, 'every file ran once')
      return new Set(pids)
    }
    const first = await pidsOfRun()
    assert.equal(first.size, 2, 'a run with no history starts two workers')
    const second = await pidsOfRun()
    assert.ok(second.size < 8, `${second.size} workers with history`)
  })
})
