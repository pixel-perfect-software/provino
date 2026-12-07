// A coordinator, run as its own process (with whatever flags the test gives it): it starts a
// threads worker with an explicit `execArgv` of its own flags and the config's (`argv[2]`), as
// `provino run` does for a config's `execArgv`, then stops it. Prints `started`, or the code the
// start failed with.
import { threadsTransport } from '@provino/orchestrator'
import { initFor } from '../support.ts'

const configFlag = process.argv[2] ?? '--conditions=provino-exec-test'
try {
  const transport = await threadsTransport({
    entry: new URL('./echo-worker.ts', import.meta.url),
    execArgv: [...process.execArgv, configFlag],
  }).create(initFor('threads'))
  await transport.terminate(false)
  console.log('started')
} catch (error) {
  const { code, cause } = error as { code?: unknown; cause?: { code?: unknown } }
  console.log(String(cause?.code ?? code))
}
