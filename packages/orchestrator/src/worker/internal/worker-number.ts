// A worker's number in the environment variable its policy names (`orchestrator.workerIdVariable`).
// The real `process`, from `node:process`: inside an outer worker's file the global one is a copy.
import process from 'node:process'

/**
 * Puts `number` in `process.env[name]` and returns what puts the earlier value back (or removes the
 * variable when there was none). A variable that was absent reads `undefined`, so an empty string
 * the process held is restored as an empty string.
 */
export function setWorkerNumber(name: string, number: number): () => void {
  const before = process.env[name]
  process.env[name] = String(number)
  return () => {
    if (before === undefined) delete process.env[name]
    else process.env[name] = before
  }
}
