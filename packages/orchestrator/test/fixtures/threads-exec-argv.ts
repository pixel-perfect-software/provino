// A coordinator, run as its own process (with whatever flags the test gives it): it starts a
// threads worker with an explicit `execArgv` of its own flags and the config's (`argv[2]`), as
// `provino run` does for a config's `execArgv`, then stops it. Prints one JSON line: `started`
// and the thread's own `execArgv`, or the code the start failed with.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { threadsTransport } from '@provino/orchestrator'
import { initFor } from '../support.ts'

const configFlag = process.argv[2] ?? '--conditions=provino-exec-test'
const dir = mkdtempSync(join(tmpdir(), 'provino-exec-argv-'))
const out = join(dir, 'exec-argv.json')
try {
  const transport = await threadsTransport({
    entry: new URL('./exec-argv-worker.ts', import.meta.url),
    execArgv: [...process.execArgv, configFlag],
    env: { ...process.env, PROVINO_TEST_EXEC_ARGV_OUT: out },
  }).create(initFor('threads'))
  await transport.terminate(false)
  console.log(
    JSON.stringify({ result: 'started', threadExecArgv: JSON.parse(readFileSync(out, 'utf8')) }),
  )
} catch (error) {
  console.log(JSON.stringify({ result: String((error as { code?: unknown }).code) }))
} finally {
  rmSync(dir, { recursive: true, force: true })
}
