// Finds the real `corepack` executable once, in the parent process, so an install spawns an
// absolute path: the install's own environment (`baseEnv`) has a short PATH and a HOME inside the
// work directory, where neither a mise shim nor mise's own install directory can be found.
import { execFile } from 'node:child_process'
import { access, constants, realpath } from 'node:fs/promises'
import path from 'node:path'
import { HarnessError } from '../errors.ts'

/**
 * What the lookup asks of the machine, so a test can answer without `mise` or a file system.
 * @public
 */
export interface CorepackLookup {
  /** The parent's full environment (default `process.env`). */
  readonly env?: NodeJS.ProcessEnv | undefined
  /** What `mise which corepack` printed, or `undefined` when `mise` is absent or does not answer. */
  readonly mise?: ((env: NodeJS.ProcessEnv) => Promise<string | undefined>) | undefined
  /** Whether a file can be run. */
  readonly isExecutable?: ((file: string) => Promise<boolean>) | undefined
  /** Resolves symlinks. */
  readonly realpath?: ((file: string) => Promise<string>) | undefined
}

const MISE_TIMEOUT_MS = 10_000

function askMise(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      'mise',
      ['which', 'corepack'],
      { env, timeout: MISE_TIMEOUT_MS, encoding: 'utf8' },
      (error, stdout) => {
        // stderr is separate, so a warning from mise never reaches the answer.
        resolve(error === null ? stdout.trim().split('\n').pop() : undefined)
      },
    )
  })
}

async function canRun(file: string): Promise<boolean> {
  try {
    await access(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Where mise keeps its shims: a shim execs `mise`, which needs mise's data under the real HOME. */
function shimsDir(env: NodeJS.ProcessEnv): string | undefined {
  const data =
    env.MISE_DATA_DIR ??
    (env.XDG_DATA_HOME === undefined
      ? env.HOME === undefined
        ? undefined
        : path.join(env.HOME, '.local', 'share', 'mise')
      : path.join(env.XDG_DATA_HOME, 'mise'))
  return data === undefined ? undefined : path.join(data, 'shims')
}

function isShim(file: string, dir: string | undefined): boolean {
  const marker = `${path.sep}mise${path.sep}shims${path.sep}`
  return file.includes(marker) || (dir !== undefined && file.startsWith(dir + path.sep))
}

/**
 * The absolute path of the real `corepack`: `mise which corepack` when mise answers, else the
 * first `corepack` on the parent's PATH. A path inside mise's shims directory is refused, since a
 * shim cannot run under the install's HOME. Throws `HARNESS_CORPUS_INSTALL_FAILED` when none is
 * found.
 * @public
 */
export async function resolveCorepack(lookup: CorepackLookup = {}): Promise<string> {
  const env = lookup.env ?? process.env
  const mise = lookup.mise ?? askMise
  const isExecutable = lookup.isExecutable ?? canRun
  const real = lookup.realpath ?? realpath
  const shims = shimsDir(env)
  const candidates: string[] = []
  const answered = await mise(env)
  if (answered !== undefined && answered !== '') candidates.push(answered)
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    if (path.isAbsolute(dir)) candidates.push(path.join(dir, 'corepack'))
  }
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate) || isShim(candidate, shims)) continue
    if (!(await isExecutable(candidate))) continue
    const resolved = await real(candidate)
    if (isShim(resolved, shims)) continue
    return resolved
  }
  throw new HarnessError(
    'HARNESS_CORPUS_INSTALL_FAILED',
    'corepack was not found: Node 26 ships none, and mise.toml pins it; run "mise install" and try again',
  )
}
