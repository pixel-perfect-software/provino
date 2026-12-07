// A worker that runs nothing and, as it loads, writes its own `process.execArgv` to the file
// `PROVINO_TEST_EXEC_ARGV_OUT` names (a thread's is the `execArgv` it was started with).
import { writeFileSync } from 'node:fs'
import { startWorker } from '@provino/orchestrator/worker'
import type { WorkerMain } from '@provino/types'

const out = process.env.PROVINO_TEST_EXEC_ARGV_OUT
if (out !== undefined) writeFileSync(out, JSON.stringify(process.execArgv))

const main: WorkerMain = (port) => startWorker(port, { runFile: async () => undefined })
export default main
