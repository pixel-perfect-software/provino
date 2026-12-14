// Console capture (T9.4): every console call and every direct stream write becomes a `console`
// event in the packer's queue, so console output keeps its place among the runtime events, tied to
// the task running when it was written. A real `Console` does the formatting (groups, `%s`,
// `table`, `count`), so the text is what Node would have printed.
import { Console } from 'node:console'
import { StringDecoder } from 'node:string_decoder'
import type { RuntimeEventOf, TaskId } from '@provino/types'
import { flushStream } from './stdio.ts'

/**
 * The part of a writable stream the capture patches: `process.stdout`, `process.stderr`, or a
 * stand-in.
 * @public
 */
export interface WritableLike {
  write(chunk: string | Uint8Array, ...rest: unknown[]): boolean
}

/**
 * Options for `createConsoleCapture`.
 * @public
 */
export interface ConsoleCaptureOptions {
  readonly emit: (event: RuntimeEventOf<'console'>) => void
  /** The task running now (the current-test lookup), or `null` outside any task. */
  readonly currentTaskId: () => TaskId | null
  /** The event clock. Default: `performance.now`, read from the global at each call (fake timers can move it). */
  readonly now?: () => number
  /**
   * Whether a console call keeps its call site as the event's `origin` (`orchestrator.consoleOrigin`
   * is `stack`). Read at each call, since the policy arrives with the worker's init. Default: no.
   */
  readonly origin?: () => boolean
  /**
   * Whether each `reset` makes a new console object (`false`: one object for the capture's life,
   * still with a fresh console behind it). Read at each reset, since the isolation tier arrives
   * with the worker's init. Default: yes.
   */
  readonly perFile?: () => boolean
}

/**
 * What `install` patched, and how to undo it.
 * @public
 */
export interface InstalledCapture {
  /** Writes `''` through each stream's own `write` and waits for its callback (Vitest's flush). */
  flush(): Promise<void>
  /**
   * Gives the streams and the console back. Called again, it only puts the replaced console back
   * if something has put the capture's console on the target since (an environment's teardown
   * that restores the console it found): the streams are restored once.
   */
  restore(): void
}

/**
 * A console whose output becomes events, plus stream patching.
 * @public
 */
export interface ConsoleCapture {
  /**
   * Install it as a test file's `console` (an environment's global, or `globalThis`). Each
   * `reset` makes a new object, so what one file writes onto its console (`console.warn = fn`)
   * never reaches the next; an earlier file's console still writes to the capture. Its methods are
   * its own properties, as on a Node `Console`, so `{ ...console }` copies them.
   */
  readonly console: Console
  /**
   * Gives `console` a new object, with a fresh console behind it: no method a file replaced, and
   * no open group, count or timer, carries over. The target `install` put a console on gets the
   * new object too, while it still holds one of the capture's (a console someone else put there
   * stays). With `perFile` false (a worker at isolation `none`, whose files share everything) the
   * object stays the same and only the console behind it is fresh.
   */
  reset(): void
  /**
   * Replaces `target.console` with the capture's console (when `target` is given) and patches
   * `write` on the given streams, so direct writes become `level: null` events. A console call for
   * which `options.passThrough` says `true` goes to the console it replaced instead, uncaptured.
   */
  install(
    streams: { readonly stdout: WritableLike; readonly stderr: WritableLike },
    target?: { console: Console },
    options?: InstallOptions,
  ): InstalledCapture
}

/**
 * Options for `ConsoleCapture.install`.
 * @public
 */
export interface InstallOptions {
  /**
   * Asked at each console call made through one of the capture's consoles (not one a method makes
   * through another):
   * `true` sends it to the console `install` replaced, as if no capture were there. An in-band
   * worker shares `globalThis.console` with the coordinator, whose reporters must still print.
   */
  readonly passThrough?: () => boolean
}

/**
 * The registered key under which the base every file's console inherits from holds the console an
 * installed capture replaced (`install` with a target), so a worker started inside this one's
 * process (an inline worker in a test file this worker runs) finds it: the two workers are two
 * copies of this module.
 */
const REPLACED_CONSOLE: unique symbol = Symbol.for('provino.console.replaced')

/**
 * When `target.console` is another worker's capture, puts the console that capture replaced on
 * `target` and returns the function that puts the capture back; `undefined` otherwise. See
 * `internal/runtime/process-globals.ts`.
 * @internal
 */
export function setAsideOuterConsole(
  target: { console: Console } = globalThis,
): (() => void) | undefined {
  const found = target.console
  const replaced: unknown = Reflect.get(found, REPLACED_CONSOLE)
  if (replaced === undefined) return undefined
  target.console = replaced as Console
  return () => {
    target.console = found
  }
}

/**
 * Creates a console capture that sends each write to `emit`.
 * @public
 */
export function createConsoleCapture(options: ConsoleCaptureOptions): ConsoleCapture {
  const now = options.now ?? (() => performance.now())
  /** The console method being called through the capture's console, innermost call first. */
  let level: string | null = null

  /** The call site of the console method being called, kept until its text is recorded. */
  let site: string | null = null

  const record = (stream: 'stdout' | 'stderr', text: string, from: string | null): void => {
    if (text === '') return
    options.emit({
      type: 'console',
      taskId: options.currentTaskId(),
      stream,
      level: from,
      text,
      origin: from === null ? null : site,
      t: now(),
    })
  }
  // With `ignoreErrors: false` a Console only calls `write` on its streams (and reads `isTTY` for
  // colour, which a sink without one leaves off).
  const sink = (stream: 'stdout' | 'stderr'): NodeJS.WritableStream => {
    const writable: WritableLike = {
      write(chunk) {
        record(stream, typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(), level)
        return true
      },
    }
    return writable as NodeJS.WritableStream
  }
  // `ignoreErrors: false`: a sink never throws, and the default would add and remove an `error`
  // listener around every write.
  const fresh = (): Console =>
    new Console({ stdout: sink('stdout'), stderr: sink('stderr'), ignoreErrors: false })

  /** A Console's methods are its own bound properties; seen as a record of them. */
  type Methods = Record<string, (...args: unknown[]) => unknown>
  let inner = fresh() as unknown as Methods
  /** Whether a method ran since the last reset: a file that never logs keeps its console. */
  let used = false
  /** While installed with `passThrough`: the console it replaced, and when a call goes to it. */
  let forward: { readonly to: Methods; readonly when: () => boolean } | undefined
  /** The names of a Console's own methods, in a Console's own order. */
  const names = Object.keys(inner).filter((name) => typeof inner[name] === 'function')
  // A console handed out has, as its own properties, methods that call the current inner Console.
  // The inner methods that print through others (`count`, `table`, `assert`, `trace`, `group`)
  // call the inner instance's own, unwrapped ones, so they keep the outer method's level. A call
  // that comes back through a console (an `inspect.custom` that logs) is recorded under its own.
  const method = (name: string): Methods[string] => {
    const call = (...args: unknown[]): unknown => {
      if (level === null && forward !== undefined && forward.when()) {
        const passed = forward.to[name]
        if (typeof passed === 'function') return Reflect.apply(passed, forward.to, args)
      }
      const outer = level
      const outerSite = site
      level = name
      used = true
      // Only the outermost call (the user's) gives the site: a method that prints through
      // others keeps it.
      if (outer === null && options.origin?.() === true)
        site = callSite(call, name === 'warn' || name === 'error')
      try {
        return Reflect.apply(inner[name] as Methods[string], inner, args)
      } finally {
        level = outer
        site = outerSite
      }
    }
    return call
  }
  const withMethods = (target: Console): Console => {
    const methods = target as unknown as Methods
    for (const name of names) methods[name] = method(name)
    return target
  }
  // `front` is the base every file's console inherits from: it holds the console `install`
  // replaced (so a worker started inside a file finds that console through the file's), and each
  // file's console has methods of its own, so what a file writes onto its console stays on that
  // object.
  const front = withMethods(Object.create(Console.prototype) as Console)
  const forFile = (): Console => withMethods(Object.create(front) as Console)
  let current = forFile()
  /** Where `install` put the console, until it is restored. */
  let installedOn: { console: Console } | undefined
  /** Whether `candidate` is a console made from the front. */
  const isOwn = (candidate: unknown): boolean =>
    typeof candidate === 'object' &&
    candidate !== null &&
    Object.getPrototypeOf(candidate) === front

  return {
    get console() {
      return current
    },
    reset() {
      // One object for the worker under isolation `none`: its environment is set up once and keeps
      // the console it was given (a window's virtual console logs through it), so a later file's
      // spy must be on that same object.
      if (options.perFile?.() !== false) current = forFile()
      // The target `install` put a console on follows: a file whose environment installs no console
      // of its own (one that runs on the worker's global) gets the new one there.
      if (installedOn !== undefined && isOwn(installedOn.console)) installedOn.console = current
      if (!used) return
      inner = fresh() as unknown as Methods
      used = false
    },
    install(streams, target, installOptions) {
      const previousConsole = target?.console
      installedOn = target
      if (target !== undefined) target.console = current
      // What a worker started inside this one's process puts back for its own life
      // (`setAsideOuterConsole`): the console as it was before this capture.
      if (previousConsole !== undefined) {
        Reflect.defineProperty(front, REPLACED_CONSOLE, {
          value: previousConsole,
          configurable: true,
        })
      }
      const passThrough = installOptions?.passThrough
      const installedForward =
        previousConsole === undefined || passThrough === undefined
          ? undefined
          : { to: previousConsole as unknown as Methods, when: passThrough }
      forward = installedForward
      let restored = false
      const patched = [
        patch(streams.stdout, 'stdout', record),
        patch(streams.stderr, 'stderr', record),
      ]
      return {
        flush: async () => {
          // Restored, the streams are their own again: nothing of the capture's is left to flush.
          if (restored) return
          await Promise.all(patched.map((stream) => stream.flush()))
        },
        restore() {
          // `forward` stays: code that kept a file's console (a module that took `console` at load)
          // still reaches the console it replaced, until another install says otherwise.
          if (!restored) {
            restored = true
            for (const stream of patched) stream.restore()
            if (Reflect.get(front, REPLACED_CONSOLE) === previousConsole)
              Reflect.deleteProperty(front, REPLACED_CONSOLE)
            if (installedOn === target) installedOn = undefined
            if (target !== undefined && previousConsole !== undefined)
              target.console = previousConsole
          } else if (
            target !== undefined &&
            isOwn(target.console) &&
            previousConsole !== undefined
          ) {
            target.console = previousConsole
          }
        },
      }
    },
  }
}

/**
 * Patches one stream's `write` to record instead; returns its flush through the real write, and
 * the undo. Text is decoded as the terminal would see the bytes: a string chunk is encoded with
 * its encoding, a byte chunk ignores one, and one UTF-8 decoder per stream carries a character
 * split across writes.
 */
function patch(
  stream: WritableLike,
  name: 'stdout' | 'stderr',
  record: (stream: 'stdout' | 'stderr', text: string, from: string | null) => void,
): { flush(): Promise<void>; restore(): void } {
  const own = Object.hasOwn(stream, 'write')
  const original = stream.write
  const decoder = new StringDecoder('utf8')
  stream.write = function write(chunk: string | Uint8Array, ...rest: unknown[]): boolean {
    const encoding = typeof rest[0] === 'string' && Buffer.isEncoding(rest[0]) ? rest[0] : 'utf8'
    const bytes =
      typeof chunk === 'string'
        ? Buffer.from(chunk, encoding)
        : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    record(name, decoder.write(bytes), null)
    const callback = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined
    if (callback !== undefined) process.nextTick(callback)
    return true
  }
  return {
    flush: () => flushStream(stream as Parameters<typeof flushStream>[0], original),
    restore() {
      if (own) stream.write = original
      else delete (stream as Partial<WritableLike>).write
    },
  }
}

/**
 * The call site of a console method as Jest's `BufferedConsole` keeps it: for `log` and the other
 * quiet kinds the one `at …` line of the call (Jest prints only the first frame of those); for
 * `warn` and `error` (`all`), whose text Jest prints with a code frame and every frame outside
 * Jest, the whole stack (at least V8's default depth of 10, as Jest's `ErrorWithStack` captures, and
 * deeper when the process's `Error.stackTraceLimit` is: `OrchestratorPolicy.stackTraceLimit`). Frames
 * are named as the worker's stack formatter names them (`at Object.log (file:4:11)` under the Jest
 * dialect: DV88).
 * `below` is the console method's own wrapper (`call`), whose frame and those above it are left
 * out. `null` when the frame can't be read: reading `.stack` runs the user's `Error.prepareStackTrace`, which
 * may throw or return something that is no string (`callsites` and `depd` do).
 */
function callSite(below: (...args: never[]) => unknown, all: boolean): string | null {
  const holder: { stack?: unknown } = {}
  const limit = Error.stackTraceLimit
  let stack: unknown
  try {
    Error.stackTraceLimit = all ? Math.max(10, limit) : 1
    Error.captureStackTrace(holder, below)
    stack = holder.stack
  } catch {
    return null
  } finally {
    Error.stackTraceLimit = limit
  }
  if (typeof stack !== 'string') return null
  const lines = stack.split('\n').filter((line) => line.trimStart().startsWith('at '))
  const frame = lines[0]
  if (frame === undefined) return null
  // The frame as V8 (and the worker's source-mapped formatter, DV88) names it, as Jest keeps it.
  const first = frame.trim()
  const place = first
    .slice(first.indexOf(' (') === -1 ? 3 : first.indexOf(' (') + 2)
    .replace(/\)$/, '')
  if (!/:\d+:\d+$/.test(place)) return null
  return all ? [first, ...lines.slice(1)].join('\n') : first
}
