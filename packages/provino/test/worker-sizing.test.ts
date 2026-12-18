// D301: the pool starts only the workers a run's predicted work needs, with --maxWorkers the cap.
// One project of twenty tiny files at --maxWorkers=8: the first run has no history and starts all
// eight at once, as Jest does; the second plans from the file times and the start cost the first
// recorded, and starts fewer than eight worker processes. Every test passes both times.
import assert from 'node:assert/strict'
import { readFile, rm } from 'node:fs/promises'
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
    // No history: the cap at once, twenty files on eight workers. Nothing adds a ninth.
    assert.equal((await pidsOfRun()).size, 8, 'the history-free run starts the cap')
    const cache = JSON.parse(
      await readFile(project.path('node_modules/.cache/provino/results.json'), 'utf8'),
    ) as {
      projects?: Record<string, Record<string, unknown>>
      startCosts?: { keys?: Record<string, { ready: number[]; cold: number[] }> }
    }
    const costs = Object.values(cache.startCosts?.keys ?? {})
    assert.ok(costs.length > 0, 'the first run recorded a start cost')
    assert.ok(costs.every(({ ready }) => ready.length > 0 && ready.every((m) => m > 0)))
    const recorded = Object.values(cache.projects ?? {}).flatMap((p) => Object.keys(p))
    assert.ok(recorded.length > 0, 'the first run recorded file history')
    const second = await pidsOfRun()
    assert.ok(second.size < 8, `${second.size} workers with history`)
  })
})
