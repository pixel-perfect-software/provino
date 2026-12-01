// The real worker entry, in a process that answers its stop and then can't exit: an `exit` listener
// that never returns holds `process.exit` (as a native addon's teardown can on Linux, #247), and
// SIGTERM is ignored, so only SIGKILL ends it. It notes its pid (`takeWorkerPids` in
// `test/support.ts`): load it only through the forks transport.
import main from '@provino/orchestrator/worker/main'
import { recordPid } from './record-pid.ts'

recordPid()
process.on('SIGTERM', () => {})
process.on('exit', () => {
  for (;;) {
    // Holds the exit until the coordinator kills the process.
  }
})

export default main
