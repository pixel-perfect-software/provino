import { performance } from 'node:perf_hooks'
import { StringDecoder } from 'node:string_decoder'
import { spawnInGroup } from './spawn-in-group.ts'

/**
 * Turns the command a caller means to run into the one that is spawned (B16: `sandbox-exec -p
 * <profile>` around it). The working directory, environment and deadline are unchanged.
 * @public
 */
export type CommandWrap = (
  command: string,
  args: readonly string[],
) => { readonly command: string; readonly args: readonly string[] }

/**
 * What `runProcess` needs. The deadline is either a time limit or a signal, so a caller (or a test)
 * can own the clock.
 * @public
 */
export interface ProcessOptions {
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  /** The whole process group is terminated after this long. Default: no limit. */
  readonly timeoutMs?: number
  /** The whole process group is terminated when it aborts. */
  readonly deadline?: AbortSignal
  /** How long a terminated group may take to exit before it is killed. Default: 2 s. */
  readonly killGraceMs?: number
  /** How long to wait for the output pipes after the process exits. Default: 0.5 s. */
  readonly stdioGraceMs?: number
  /** How much of the end of the output `output` keeps, in characters. Default: 4000. */
  readonly tailChars?: number
  /** Called with each chunk of output as it arrives. */
  readonly onOutput?: (chunk: string) => void
  /** Also keep all of stdout and all of stderr, each on its own (`ProcessResult.streams`). */
  readonly keepStreams?: boolean
  /**
   * Called once, right after the spawn, with the id of the process group the command leads (its
   * pid), so a caller can record it where a later process finds it. Not called on Windows, which
   * has no groups, or when the spawn failed.
   */
  readonly onGroup?: (pgid: number) => void
}

/**
 * How a run ended.
 * @public
 */
export interface ProcessResult {
  /** `null` when a signal ended it. */
  readonly exitCode: number | null
  readonly signal: NodeJS.Signals | null
  /** The end of stdout and stderr together. */
  readonly output: string
  /** The time limit or the deadline passed and the process group was terminated. */
  readonly timedOut: boolean
  /** Milliseconds from just before the spawn to the process's exit. */
  readonly wallMs: number
  /** Signals that could not be sent to the group, other than to a group that was already gone. */
  readonly problems: readonly string[]
  /** All of stdout and all of stderr, with `keepStreams` only. */
  readonly streams?: { readonly stdout: string; readonly stderr: string }
}

const DEFAULT_TAIL_CHARS = 4_000
const DEFAULT_STDIO_GRACE_MS = 500

/** Resolves when `closed` does, or after `graceMs`, whichever is first. */
function untilClosedOrGrace(closed: Promise<void>, graceMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, graceMs)
    void closed.then(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/**
 * Runs a command as the leader of its own process group (`spawnInGroup`) and captures the end of
 * its output. The deadline is checked by this function's own timers, not the child's state: it ends
 * a run that hangs, and a run whose output pipes a grandchild keeps open after the child exits
 * settles once `stdioGraceMs` has passed. It resolves for any exit, a timeout included, and rejects
 * only if the process can't be started.
 * @public
 */
export async function runProcess(
  command: string,
  args: readonly string[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  const tailChars = options.tailChars ?? DEFAULT_TAIL_CHARS
  const startedAt = performance.now()
  const { child, exited } = spawnInGroup(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.deadline === undefined ? {} : { deadline: options.deadline }),
    ...(options.killGraceMs === undefined ? {} : { killGraceMs: options.killGraceMs }),
  })
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
  if (process.platform !== 'win32' && child.pid !== undefined) options.onGroup?.(child.pid)

  let output = ''
  let collecting = true
  const streams = { stdout: '', stderr: '' }
  const take = (name: keyof typeof streams, text: string): void => {
    if (!collecting || text === '') return
    const joined = output + text
    output = joined.length > tailChars ? joined.slice(joined.length - tailChars) : joined
    options.onOutput?.(text)
    if (options.keepStreams === true) streams[name] += text
  }
  for (const name of ['stdout', 'stderr'] as const) {
    // One decoder per stream: a character split across two chunks is decoded whole.
    const decoder = new StringDecoder('utf8')
    child[name]?.on('data', (chunk: Buffer) => take(name, decoder.write(chunk)))
    child[name]?.on('end', () => take(name, decoder.end()))
  }

  try {
    const exit = await exited
    // The pipes get a short grace to drain; 'close' settles sooner when nothing holds them.
    await untilClosedOrGrace(closed, options.stdioGraceMs ?? DEFAULT_STDIO_GRACE_MS)
    return {
      exitCode: exit.exitCode,
      signal: exit.signal,
      output,
      timedOut: exit.timedOut,
      wallMs: exit.endedAt - startedAt,
      problems: exit.problems,
      ...(options.keepStreams === true ? { streams: { ...streams } } : {}),
    }
  } finally {
    // Pipes a grandchild still holds would keep the loop, and this promise, waiting.
    collecting = false
    child.stdout?.destroy()
    child.stderr?.destroy()
  }
}
