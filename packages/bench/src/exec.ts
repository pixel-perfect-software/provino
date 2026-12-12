import { type FileHandle, mkdtemp, open, rm } from 'node:fs/promises'
import { constants, tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { Readable } from 'node:stream'
import { type GroupExit, type ProcessResult, runProcess, spawnInGroup } from '@provino/harness'
import { BenchError } from './errors.ts'
import { errorMessage } from './internal/guards.ts'
import { startRssSampler } from './tree-rss.ts'

/**
 * How long one run may take before it is killed: 30 minutes.
 * @public
 */
export const DEFAULT_RUN_TIMEOUT_MS: number = 30 * 60 * 1000

/**
 * The longest timeout a run can have: `setTimeout` fires at once for anything above 2^31 - 1 ms
 * (about 24.8 days).
 * @public
 */
export const MAX_RUN_TIMEOUT_MS: number = 2 ** 31 - 1

/**
 * The exit code of a run that was killed for taking too long, as `timeout(1)` reports it.
 * @public
 */
export const TIMEOUT_EXIT_CODE = 124

/**
 * How much of a run's output `runPlanned` keeps, from the end, for a message.
 * @public
 */
export const TAIL_CHARS = 6000

/**
 * How many lines of a timed run's output `execProcess` keeps, from the end.
 * @public
 */
export const OUTPUT_TAIL_LINES = 200

/** The most bytes of a run's output read back from its end, so a chatty run never grows the bench. */
const OUTPUT_TAIL_CHARS = 64 * 1024

/**
 * One process to run. `env` is added on top of the bench process's own environment, or is the whole
 * environment with `envOnly`.
 * @public
 */
export interface ExecRequest {
  readonly argv: readonly string[]
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  /**
   * `env` is the process's whole environment, with nothing of the bench's own: a corpus run's
   * sandbox allowlist, which must not gain the caller's variables.
   */
  readonly envOnly?: boolean
  /**
   * A run that lasts longer is killed with its whole process group and reported as exit
   * `TIMEOUT_EXIT_CODE`. A whole number of milliseconds from 1 to `MAX_RUN_TIMEOUT_MS`. Default
   * `DEFAULT_RUN_TIMEOUT_MS`.
   */
  readonly timeoutMs?: number
  /**
   * How long a timed-out group has to exit after SIGTERM before it gets SIGKILL, in milliseconds.
   * Default 2000.
   */
  readonly killGraceMs?: number
  /**
   * Called with the run's process group id (the group leader's pid) as soon as it is spawned, so a
   * caller can record it (a corpus suite writes it into its held tree's lock).
   */
  readonly onGroup?: (pgid: number) => void
}

/**
 * What one run of a process measured.
 * @public
 */
export interface ExecOutcome {
  readonly exitCode: number
  /** Wall time from just before the spawn to the process's exit. */
  readonly wallMs: number
  /** User CPU of the command and everything it waited for. */
  readonly cpuUserMs?: number
  readonly cpuSysMs?: number
  /** Peak RSS in MiB, summed over the process tree. */
  readonly peakRssMb?: number
  /** Measurements that couldn't be taken, and why. */
  readonly warnings?: readonly string[]
  /**
   * The last `OUTPUT_TAIL_LINES` lines of the run's stdout and stderr together, in the order they
   * were written, so a failed run can be diagnosed and its summary line read. Absent when the run
   * wrote nothing.
   */
  readonly outputTail?: string
}

/**
 * Runs a process and measures it. `runBench` takes one so unit tests can use a fake; the default
 * is `execProcess`.
 * @public
 */
export type ExecProcess = (request: ExecRequest) => Promise<ExecOutcome>

/**
 * The shell script that wraps every timed command: run it with fd 3 closed so no child can hold
 * the pipe open, then write the `times` builtin's output to the shell's own fd 3.
 */
const TIMES_WRAPPER = '"$@" 3>&-; s=$?; times >&3; exit $s'

const TIME_PATTERN = /(\d+)m(\d+(?:\.\d+)?)s/g

function toMs(match: RegExpExecArray): number {
  const minutes = Number(match[1])
  const seconds = Number(match[2])
  // dash up to 0.5.10.2 (Ubuntu 20.04, Debian 10) prints minutes = total / 60 but seconds = the
  // whole total, so 100 s is `1m100.000000s`. A correct shell never prints 60 seconds or more,
  // so a seconds field that large is the total and the minutes are redundant.
  return (seconds >= 60 ? seconds : minutes * 60 + seconds) * 1000
}

/**
 * Parses the POSIX `times` builtin: line 1 is the shell's own user and system time, line 2 is its
 * children's, each as `XmY.ZZZs`. Returns the children's, which is the command and everything it
 * waited for, or `undefined` if the second line doesn't hold two times.
 * @public
 */
export function parseTimes(
  text: string,
): { readonly userMs: number; readonly sysMs: number } | undefined {
  const line = text.trim().split('\n')[1]
  if (line === undefined) return undefined
  const times = [...line.matchAll(TIME_PATTERN)]
  const [user, sys] = times
  if (times.length !== 2 || user === undefined || sys === undefined) return undefined
  return { userMs: toMs(user), sysMs: toMs(sys) }
}

/**
 * The last `maxLines` lines of `text` (a trailing newline is no line of its own).
 * @public
 */
export function lastLines(text: string, maxLines: number = OUTPUT_TAIL_LINES): string {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines.slice(-maxLines).join('\n')
}

/**
 * Where a timed run's stdout and stderr go: one file, given to the child as both fds, so nothing
 * is read or decoded while the run is timed. `tail` reads the end of it after the run (the last
 * `OUTPUT_TAIL_CHARS` bytes, cut to whole lines, then `OUTPUT_TAIL_LINES` of them), and `dispose`
 * closes and removes it.
 */
async function openCapture(): Promise<{
  readonly fd: number
  tail(): Promise<string>
  dispose(): Promise<void>
}> {
  const dir = await mkdtemp(join(tmpdir(), 'provino-bench-out-'))
  const path = join(dir, 'output')
  let handle: FileHandle
  try {
    handle = await open(path, 'w+')
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }
  let closed = false
  return {
    fd: handle.fd,
    async tail() {
      const { size } = await handle.stat()
      const start = Math.max(0, size - OUTPUT_TAIL_CHARS)
      const buffer = Buffer.alloc(size - start)
      await handle.read(buffer, 0, buffer.length, start)
      let text = buffer.toString('utf8')
      // A read that starts inside the file starts inside a line: that partial line goes.
      if (start > 0) text = text.slice(text.indexOf('\n') + 1)
      return lastLines(text)
    },
    async dispose() {
      if (!closed) {
        closed = true
        await handle.close().catch(() => undefined)
      }
      await rm(dir, { recursive: true, force: true })
    },
  }
}

async function readAll(stream: unknown): Promise<string> {
  if (!(stream instanceof Readable)) return ''
  stream.setEncoding('utf8')
  let text = ''
  for await (const chunk of stream) text += chunk
  return text
}

/**
 * The exit code to report for a process: its own, or 128 plus the signal number when a signal
 * ended it.
 * @public
 */
export function exitCodeOf(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code
  return 128 + (signal === null ? 1 : (constants.signals[signal] ?? 0))
}

/**
 * The exit code to report for a finished `runPlanned` process: `TIMEOUT_EXIT_CODE` when it was
 * killed for its time, else `exitCodeOf`.
 * @public
 */
export function processExitCode(
  result: Pick<ProcessResult, 'exitCode' | 'signal' | 'timedOut'>,
): number {
  return result.timedOut ? TIMEOUT_EXIT_CODE : exitCodeOf(result.exitCode, result.signal)
}

/**
 * Whether `ms` is a whole number of milliseconds from `min` up to `MAX_RUN_TIMEOUT_MS`, the range
 * a timer can hold. The one rule for every timeout the bench takes.
 * @public
 */
export function isTimerMs(ms: number, min: number): boolean {
  return Number.isInteger(ms) && ms >= min && ms <= MAX_RUN_TIMEOUT_MS
}

/**
 * Throws `BENCH_INVALID_SPEC` unless `ms` passes `isTimerMs`.
 * @public
 */
export function checkMs(ms: number, name: string, min: number): void {
  if (!isTimerMs(ms, min)) {
    throw new BenchError(
      'BENCH_INVALID_SPEC',
      `${name} must be a whole number of milliseconds from ${min} to ${MAX_RUN_TIMEOUT_MS}; got ${ms}`,
    )
  }
}

/**
 * A duration for messages: whole minutes as `5 min`, anything else in seconds.
 * @public
 */
export function describeDuration(ms: number): string {
  return ms % 60_000 === 0 ? `${ms / 60_000} min` : `${ms / 1000} s`
}

/**
 * Runs the request under a POSIX `sh` wrapper and measures it: wall time from `performance.now()`
 * around the process, user and system CPU from the `times` builtin (written to a spare fd), and
 * peak tree RSS from a 25 ms sampler. Its stdout and stderr both go to one temp file, read after
 * the run for its last `OUTPUT_TAIL_LINES` lines and removed. Measurements that can't be taken are
 * left out and named in `warnings`; the process still runs. Not supported on Windows.
 *
 * The command runs in its own process group (`spawnInGroup`). A run that outlasts `timeoutMs` gets
 * SIGTERM for the whole group, then SIGKILL after `killGraceMs`; it is reported as exit
 * `TIMEOUT_EXIT_CODE` with a "timed out" warning, so it is kept as a failed run. The end time is
 * still taken when the shell exits, before the group is waited for. If the bench process itself
 * exits mid-run, the group is killed so no benchmark is left running.
 * @public
 */
export const execProcess: ExecProcess = async (request) => {
  if (process.platform === 'win32') {
    throw new BenchError('BENCH_UNSUPPORTED_PLATFORM', 'the bench runs commands under a POSIX sh')
  }
  const timeoutMs = request.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS
  checkMs(timeoutMs, 'timeoutMs', 1)
  if (request.killGraceMs !== undefined) checkMs(request.killGraceMs, 'killGraceMs', 0)

  // The output file is made before the clock starts and read after the run: the child writes it
  // directly, so the timed window holds no reading or decoding of either runner's output.
  const capture = await openCapture()
  let measured: [GroupExit, string]
  let sampler: ReturnType<typeof startRssSampler> | undefined
  let text: string
  let startedAt: number
  try {
    startedAt = performance.now()
    const { child, exited } = spawnInGroup(
      '/bin/sh',
      ['-c', TIMES_WRAPPER, 'sh', ...request.argv],
      {
        cwd: request.cwd,
        env: request.envOnly === true ? request.env : { ...process.env, ...request.env },
        stdio: ['ignore', capture.fd, capture.fd, 'pipe'],
        timeoutMs,
        ...(request.killGraceMs === undefined ? {} : { killGraceMs: request.killGraceMs }),
      },
    )
    if (child.pid !== undefined) request.onGroup?.(child.pid)
    sampler = child.pid === undefined ? undefined : startRssSampler(child.pid)
    try {
      measured = await Promise.all([exited, readAll(child.stdio[3])])
    } catch (cause) {
      await sampler?.stop()
      throw new BenchError('BENCH_EXEC_FAILED', `could not run ${request.argv.join(' ')}`, {
        cause,
      })
    }
    text = await capture.tail()
  } finally {
    await capture.dispose()
  }
  const rss = await sampler?.stop()
  const [exit, timesText] = measured
  const shellExitCode = exitCodeOf(exit.exitCode, exit.signal)
  const warnings: string[] = []
  if (exit.timedOut) {
    warnings.push(
      `timed out after ${describeDuration(timeoutMs)} and was killed (the shell exited ${shellExitCode})`,
    )
  }
  for (const problem of exit.problems) warnings.push(`could not stop the process group: ${problem}`)
  const times = parseTimes(timesText)
  // A killed shell never writes its times; the timeout already says why.
  if (times === undefined && !exit.timedOut) {
    warnings.push('user and system CPU unavailable: unreadable `times` output')
  }
  if (rss?.peakMib === undefined) {
    const reason =
      rss?.lastError === undefined ? 'no sample saw the process' : errorMessage(rss.lastError)
    warnings.push(`peak tree RSS unavailable: ${reason}`)
  }
  return {
    exitCode: exit.timedOut ? TIMEOUT_EXIT_CODE : shellExitCode,
    wallMs: exit.endedAt - startedAt,
    ...(times === undefined ? {} : { cpuUserMs: times.userMs, cpuSysMs: times.sysMs }),
    ...(rss?.peakMib === undefined ? {} : { peakRssMb: rss.peakMib }),
    ...(warnings.length === 0 ? {} : { warnings }),
    ...(text === '' ? {} : { outputTail: text }),
  }
}

/**
 * Runs a planned process to its end, untimed and unmeasured (the check and the profile read its
 * report, not its numbers): the process group is killed after `timeoutMs`, and the last
 * `tailChars` of its output are kept. `envOnly` and `onGroup` work as for `execProcess`. A process
 * that can't be started is `BENCH_EXEC_FAILED`.
 * @public
 */
export async function runPlanned(
  request: Pick<ExecRequest, 'argv' | 'cwd' | 'env' | 'envOnly' | 'onGroup'>,
  timeoutMs: number,
  tailChars: number = TAIL_CHARS,
): Promise<ProcessResult> {
  const [command, ...args] = request.argv
  if (command === undefined) throw new BenchError('BENCH_EXEC_FAILED', 'empty command')
  try {
    return await runProcess(command, args, {
      cwd: request.cwd,
      env: request.envOnly === true ? request.env : { ...process.env, ...request.env },
      timeoutMs,
      tailChars,
      ...(request.onGroup === undefined ? {} : { onGroup: request.onGroup }),
    })
  } catch (cause) {
    throw new BenchError('BENCH_EXEC_FAILED', `could not run ${command}`, { cause })
  }
}
