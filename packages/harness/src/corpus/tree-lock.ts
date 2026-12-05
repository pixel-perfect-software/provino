// The lock a run holds on its subject's fixed tree location (`subjectTree`), so runs of a subject
// go one at a time. The lock file names the run's pid and, once the run has started a process
// group (a prepare step, the runner), that group, because a group can outlive a harness that a
// signal killed and keep writing into the tree the next run clones.
import { renameSync, rmSync, writeFileSync } from 'node:fs'
import { link, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { HarnessError } from '../errors.ts'
import { errorMessage, isRecord, readIfExists } from '../internal/guards.ts'
import { sleep } from '../internal/sleep.ts'
import { groupExists } from '../pty.ts'
import type { SubjectTree } from './paths.ts'

/**
 * What a lock names: the run's process and the process group it last started, if any.
 * @internal
 */
export interface TreeLockHolder {
  readonly pid: number
  readonly group?: number
}

/**
 * How a claim looks at and ends the processes a lock names (tests replace it).
 * @internal
 */
export interface TreeLockHost {
  /** Whether the process is running. Default: a signal-0 check (`EPERM` is someone else's live process). */
  readonly alive: (pid: number) => boolean
  /** Whether the process group has a member. Default: a signal-0 check on `-pgid`. */
  readonly groupAlive: (pgid: number) => boolean
  /** Sends `signal` to the whole group; a group that is gone is not an error. */
  readonly signalGroup: (pgid: number, signal: NodeJS.Signals) => void
  /** How long a group has after SIGTERM, and then after SIGKILL, to empty. Default: 2000. */
  readonly graceMs: number
}

function hasCode(error: unknown, code: string): boolean {
  return isRecord(error) && error.code === code
}

/** Whether a process is running: signal 0 checks without sending. `EPERM` is someone else's live process. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return hasCode(error, 'EPERM')
  }
}

function signalProcessGroup(pgid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pgid, signal)
  } catch (error) {
    if (!hasCode(error, 'ESRCH')) throw error
  }
}

/**
 * The real processes.
 * @internal
 */
export const defaultTreeLockHost: TreeLockHost = {
  alive: processAlive,
  groupAlive: groupExists,
  signalGroup: signalProcessGroup,
  graceMs: 2_000,
}

const POLL_MS = 10
/** How many times a claim looks again after the lock changed under it before it gives up. */
const MAX_ATTEMPTS = 4

/**
 * A lock file's text: the pid on the first line, then `group <pgid>` when the run has one.
 * @internal
 */
export function treeLockText(holder: TreeLockHolder): string {
  return holder.group === undefined ? `${holder.pid}\n` : `${holder.pid}\ngroup ${holder.group}\n`
}

function positive(text: string | undefined): number | undefined {
  const value = Number.parseInt(text ?? '', 10)
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/**
 * Reads a lock file's text, or `undefined` when it names no pid.
 * @internal
 */
export function parseTreeLock(text: string): TreeLockHolder | undefined {
  const [first, second] = text.split('\n')
  const pid = positive(first)
  if (pid === undefined) return undefined
  const group = second?.startsWith('group ') === true ? positive(second.slice(6)) : undefined
  return group === undefined ? { pid } : { pid, group }
}

/** The lock as found: what it names and which file it is (inode and change time), or `undefined` if it is gone. */
async function readLock(
  lock: string,
): Promise<{ readonly holder: TreeLockHolder | undefined; readonly id: string } | undefined> {
  let id: string
  try {
    const info = await stat(lock, { bigint: true })
    id = `${info.ino}-${info.ctimeNs}`
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return undefined
    throw error
  }
  const text = await readIfExists(lock)
  return text === undefined ? undefined : { holder: parseTreeLock(text), id }
}

function describeHolder(holder: TreeLockHolder | undefined): string {
  if (holder === undefined) return ''
  return holder.group === undefined
    ? `, pid ${holder.pid}`
    : `, pid ${holder.pid}, process group ${holder.group}`
}

/** Waits up to `ms` for a group to empty; true when it did. */
async function groupGoneWithin(pgid: number, host: TreeLockHost, ms: number): Promise<boolean> {
  const until = Date.now() + ms
  while (host.groupAlive(pgid)) {
    if (Date.now() >= until) return false
    await sleep(POLL_MS)
  }
  return true
}

/**
 * Ends the process group a stale lock names: SIGTERM, then SIGKILL after the grace. A group that
 * cannot be signalled or does not empty refuses the run, naming it.
 */
async function endStaleGroup(
  pgid: number,
  host: TreeLockHost,
  refuse: (why: string) => HarnessError,
): Promise<void> {
  if (!host.groupAlive(pgid)) return
  try {
    host.signalGroup(pgid, 'SIGTERM')
    if (await groupGoneWithin(pgid, host, host.graceMs)) return
    host.signalGroup(pgid, 'SIGKILL')
    if (await groupGoneWithin(pgid, host, host.graceMs)) return
  } catch (error) {
    throw refuse(
      `process group ${pgid}, which the run that held the lock started, is still running and could not be signalled (${errorMessage(error)}); end it (kill -TERM -${pgid}) and remove the lock`,
    )
  }
  throw refuse(
    `process group ${pgid}, which the run that held the lock started, is still running after SIGTERM and SIGKILL; end it (kill -KILL -${pgid}) and remove the lock`,
  )
}

/**
 * Takes a subject's fixed tree location for one run. The lock file is linked into place from a
 * file that already holds this pid, so it is never half-written and a second claim fails with
 * `EEXIST`. A lock held by a live process, this one included, refuses the run.
 *
 * A lock whose process is gone (a run a signal ended before its exit hook) is taken over by
 * exactly one claim: each claim that finds it links a marker named after that lock file's inode
 * and change time, which only one can create, and the one that does checks the lock is still that
 * file, ends the process group the lock names if it is still running, and renames its own lock
 * over the stale one, so there is no moment without a lock for another claim to fill. A claim
 * that finds the marker taken refuses the run.
 * @internal
 */
export async function claimTree(
  where: SubjectTree,
  subjectId: string,
  host: TreeLockHost = defaultTreeLockHost,
): Promise<void> {
  await mkdir(path.dirname(where.lock), { recursive: true })
  const pending = `${where.lock}.${process.pid}.${Math.random().toString(36).slice(2)}`
  await writeFile(pending, treeLockText({ pid: process.pid }))
  const refuse = (holder: TreeLockHolder | undefined, why: string): HarnessError =>
    new HarnessError(
      'HARNESS_CORPUS_RUN_FAILED',
      `${subjectId}: another run holds the subject's tree (${where.tree}; lock ${where.lock}${describeHolder(holder)}). ${why}`,
    )
  const waitForIt =
    'Every run of a subject uses that one tree, so runs of a subject go one at a time: wait for the other run, or remove the lock if no run is going.'
  try {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      try {
        await link(pending, where.lock)
        return
      } catch (error) {
        if (!hasCode(error, 'EEXIST')) throw error
      }
      const seen = await readLock(where.lock)
      // Released between the link and the read: try again.
      if (seen === undefined) continue
      if (seen.holder !== undefined && host.alive(seen.holder.pid)) {
        throw refuse(seen.holder, waitForIt)
      }
      const marker = `${where.lock}.takeover-${seen.id}`
      try {
        await link(pending, marker)
      } catch (error) {
        if (!hasCode(error, 'EEXIST')) throw error
        throw refuse(
          seen.holder,
          `Another run is taking over that stale lock (${marker}); if no run is going, remove both files.`,
        )
      }
      try {
        const now = await readLock(where.lock)
        // Another claim took the stale lock over and finished before this one made the marker.
        if (now?.id !== seen.id) continue
        if (seen.holder?.group !== undefined) {
          await endStaleGroup(seen.holder.group, host, (why) => refuse(seen.holder, why))
        }
        await rename(pending, where.lock)
        return
      } finally {
        await rm(marker, { force: true })
      }
    }
    throw refuse(undefined, waitForIt)
  } finally {
    await rm(pending, { force: true })
  }
}

/**
 * Writes the process group a run has just started into its lock, beside its pid, so a later run
 * that finds the lock stale ends that group before it takes the tree. The new text is written
 * beside the lock and renamed over it, so a reader never sees half of it. Synchronous, so the
 * group is on disk before the run awaits anything; a failed write keeps the lock as it was.
 * @internal
 */
export function recordTreeGroup(lock: string, pgid: number): void {
  const next = `${lock}.${process.pid}.group`
  try {
    writeFileSync(next, treeLockText({ pid: process.pid, group: pgid }))
    renameSync(next, lock)
  } catch {
    // The lock still names this pid; only the group is missing.
    rmSync(next, { force: true })
  }
}
