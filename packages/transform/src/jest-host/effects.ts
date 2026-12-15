// What a transformer does to its process besides returning code. The transform service watches
// two things: the environment its loads write (the worker replays it, as the loads would have run
// there), and `Error.prepareStackTrace` written while it transforms (a formatter that reaches the
// file's errors in Jest, so the rule must run in the worker's own realm).

/** The environment as it was. */
export type EnvSnapshot = ReadonlyMap<string, string>

/** What changed: a variable's new value, `null` for one removed. */
export type EnvDelta = Readonly<Record<string, string | null>>

export function snapshotEnv(): EnvSnapshot {
  const snapshot = new Map<string, string>()
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined) snapshot.set(name, value)
  }
  return snapshot
}

/** The variables set, changed or removed since `snapshot`. */
export function envDeltaSince(snapshot: EnvSnapshot): EnvDelta {
  const delta: Record<string, string | null> = {}
  const now = new Map(Object.entries(process.env))
  for (const [name, value] of now) {
    if (value !== undefined && snapshot.get(name) !== value) delta[name] = value
  }
  for (const name of snapshot.keys()) {
    if (!now.has(name) || now.get(name) === undefined) delta[name] = null
  }
  return delta
}

export function applyEnvDelta(delta: EnvDelta): void {
  for (const [name, value] of Object.entries(delta)) {
    if (value === null) delete process.env[name]
    else process.env[name] = value
  }
}

/**
 * Starts watching `Error.prepareStackTrace`; the returned function says whether it has been
 * written to a different value since (a rewrite of the same function is not a write).
 */
export function watchFormatter(): () => boolean {
  const before: unknown = Error.prepareStackTrace
  return () => Error.prepareStackTrace !== before
}
