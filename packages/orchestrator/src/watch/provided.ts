// What a watch session compares between runs to keep a warm worker's provided values true: each
// project's `WorkerInit.provided` as it booted. A worker keeps the values it booted with, so a
// project whose values changed needs new workers, and only that project's.
import { serialize } from 'node:v8'

/**
 * The projects (by identity) whose values in `next` differ from the ones `booted` holds, and
 * `booted` updated with `next`. A project seen for the first time is no change, and a project
 * `next` leaves out (no file this run, so no setup ran for it) keeps what it had.
 * @internal
 */
export function changedProvided(
  booted: Map<string, Buffer>,
  next: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
): Set<string> {
  const changed = new Set<string>()
  for (const [identity, values] of next) {
    const bytes = serialize(values)
    const before = booted.get(identity)
    if (before !== undefined && !bytes.equals(before)) changed.add(identity)
    booted.set(identity, bytes)
  }
  return changed
}
