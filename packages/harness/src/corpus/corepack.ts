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
  /** Resolves symlinks, only to recognise a mise shim: the path found is the path spawned. */
  readonly realpath?: ((file: string) => Promise<string>) | undefined
  /** What `<file> --version` printed, or `undefined` when it did not answer. */
  readonly version?:
    | ((file: string, env: NodeJS.ProcessEnv) => Promise<string | undefined>)
    | undefined
  /** Where the one line about a PATH fallback goes (default: stderr). */
  readonly log?: ((line: string) => void) | undefined
}

/**
 * The command and arguments that run a `corepack` found at `file`: a `.js` file runs under the
 * current Node, whatever its mode bits say; anything else runs as it is.
 * @public
 */
export function corepackCommand(
  file: string,
  args: readonly string[],
): { readonly command: string; readonly args: readonly string[] } {
  return file.endsWith('.js')
    ? { command: process.execPath, args: [file, ...args] }
    : { command: file, args }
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

function askVersion(file: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const { command, args } = corepackCommand(file, ['--version'])
  return new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { env, timeout: MISE_TIMEOUT_MS, encoding: 'utf8' },
      (error, out) => {
        resolve(error === null ? out.trim() : undefined)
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
  if (env.MISE_SHIMS_DIR !== undefined) return env.MISE_SHIMS_DIR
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

/** A shim is a link to the `mise` executable itself, wherever the shims directory is. */
function isShimTarget(resolved: string, dir: string | undefined): boolean {
  return path.basename(resolved) === 'mise' || isShim(resolved, dir)
}

/**
 * The absolute path of the real `corepack`: `mise which corepack` when mise answers, else the
 * first `corepack` on the parent's PATH, spawned as found (never its realpath). A mise shim, by
 * directory or because the path links to the `mise` executable, is refused, since a shim cannot run
 * under the install's HOME. A PATH fallback logs one line with the path and its `--version`. Throws `HARNESS_CORPUS_INSTALL_FAILED` when none is
 * found.
 * @public
 */
export async function resolveCorepack(lookup: CorepackLookup = {}): Promise<string> {
  const env = lookup.env ?? process.env
  const mise = lookup.mise ?? askMise
  const isExecutable = lookup.isExecutable ?? canRun
  const real = lookup.realpath ?? realpath
  const version = lookup.version ?? askVersion
  const log = lookup.log ?? ((line: string) => process.stderr.write(`${line}\n`))
  const shims = shimsDir(env)
  const candidates: { file: string; fromMise: boolean }[] = []
  const answered = await mise(env)
  if (answered !== undefined && answered !== '') candidates.push({ file: answered, fromMise: true })
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    if (path.isAbsolute(dir)) candidates.push({ file: path.join(dir, 'corepack'), fromMise: false })
  }
  for (const { file, fromMise } of candidates) {
    if (!path.isAbsolute(file) || isShim(file, shims)) continue
    if (!(await isExecutable(file))) continue
    if (isShimTarget(await real(file), shims)) continue
    if (!fromMise) {
      const said = await version(file, env)
      log(
        `corepack: mise gave none, using ${file} (${said === undefined ? 'no --version answer' : said})`,
      )
    }
    return file
  }
  throw new HarnessError(
    'HARNESS_CORPUS_INSTALL_FAILED',
    'corepack was not found: Node 26 ships none, and mise.toml pins it; run "mise install" and try again',
  )
}
