// The one frame above a function, read as a `CallSite`: who called it, by file name.

/**
 * The file name of the frame that called `getter` (the one frame above it), or `undefined` when
 * there is none or it has no file name. Read with its own `Error.prepareStackTrace` and
 * `Error.stackTraceLimit` of 1 whatever the process has set (a user's formatter can return
 * anything or move frames, so it is never asked); both are put back exactly, however the capture
 * ends, including a limit that was 0 or not an own property.
 * @internal
 */
export function callerFileName(getter: () => unknown): string | undefined {
  const format = Error.prepareStackTrace
  const hadLimit = Object.hasOwn(Error, 'stackTraceLimit')
  const limit = Error.stackTraceLimit
  const holder: { stack?: unknown } = {}
  try {
    Error.prepareStackTrace = (_error, frames) => frames
    Error.stackTraceLimit = 1
    Error.captureStackTrace(holder, getter)
    const frames = holder.stack
    const caller: unknown = Array.isArray(frames) ? frames[0] : undefined
    return caller === undefined
      ? undefined
      : ((caller as NodeJS.CallSite).getFileName() ?? undefined)
  } finally {
    Error.prepareStackTrace = format
    if (hadLimit) Error.stackTraceLimit = limit
    else Reflect.deleteProperty(Error, 'stackTraceLimit')
  }
}
