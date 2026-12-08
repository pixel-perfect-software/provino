// The Node immediates a file left pending, run before its globals are put back
// (`orchestrator.nodeImmediatesAtTeardown: 'drain'`).
//
// A library that takes `setImmediate` from `node:timers` (React's `act` queues its flush there)
// puts work on Node's own immediates, which `file-work.ts`' wrappers on the global timers never
// see, and that work reads the globals a setup file set. Jest's test context keeps them until it is
// dropped, so the work finds them; here the worker's global is put back per file, so the work has to
// run first.
//
// **What it waits for** is every ref'd immediate in the process, not only the file's:
// `process.getActiveResourcesInfo()` lists each as `'Immediate'` and says nothing of who queued it.
// The worker's own are in it too (the packer arms one per batch of events, the timer wrappers' idle
// ones, an in-band reporter's flush), so nearly every file pays one turn, an immediate that runs
// in microseconds. An immediate that is unref'd is not counted.
//
// **The bound is in turns only** (`DRAIN_TURNS`, 50). A wall-clock bound would count the time inside
// the callbacks it runs: one slow callback (a render, a collection, a starved CPU) would end the
// drain after its first turn and leave the immediate it queued for after the restore, which is the
// bug this module fixes. A loop that reschedules itself reaches 50 turns in about 2 ms (`local`),
// so a file pays that at most for work that never ends, and the loop is left pending.
//
// An error a drained callback throws is an uncaught exception the runtime charges as it charges any
// late one.
import { getActiveResourcesInfo } from 'node:process'
import { nextMacrotask } from '../../timers.ts'
import { DRAIN_TURNS } from './file-work.ts'

/** Whether Node counts a ref'd immediate that has not run yet. */
function pending(): boolean {
  return getActiveResourcesInfo().includes('Immediate')
}

/**
 * Yields whole event-loop turns while an immediate is pending, at most `DRAIN_TURNS`, and returns
 * how many it took.
 * @internal
 */
export async function drainNodeImmediates(): Promise<number> {
  if (!pending()) return 0
  let turns = 0
  do {
    await nextMacrotask()
    turns++
  } while (turns < DRAIN_TURNS && pending())
  return turns
}
