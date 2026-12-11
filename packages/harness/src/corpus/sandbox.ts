// The network-off sandbox third-party code runs in (DECISIONS D40). A reference run executes a
// repository's own tests, so it runs under a macOS Seatbelt profile this module generates, from
// Tyler's own terminal only: Claude Code's sandbox cannot nest `sandbox-exec` (exit 71), and an
// agent cannot check that the network is off. Everything here that can be decided without a
// sandbox is a pure function with tests; `runProbe` is what proves, on the real machine, that the
// profile holds, and `corpus run` repeats it before every repository and refuses to start if any
// attempt got out (fail closed).
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CONTAINER_CANARY, CONTAINER_ENV } from '../container.ts'
import { HarnessError } from '../errors.ts'
import { errorMessage, isRecord } from '../internal/guards.ts'
import type { CommandWrap, ProcessResult } from '../run-process.ts'
import { type CorpusDeps, defaultDeps, exitText, tailOf } from './deps.ts'
import { homeDir, tmpDir } from './paths.ts'

/** The system's `sandbox-exec`. */
const SANDBOX_EXEC = '/usr/bin/sandbox-exec'

/**
 * Paths under the real home directory the profile denies reading (B16 gap 2). The run's own `HOME`
 * is inside the run directory, so none of these is a place a test legitimately reads.
 */
export const DENIED_HOME_PATHS: readonly string[] = [
  '.ssh',
  '.aws',
  '.config',
  '.npmrc',
  '.netrc',
  '.gnupg',
  '.docker',
  '.kube',
  '.azure',
  '.git-credentials',
  'Library/Keychains',
  'Library/Group Containers/2BUA8C4S2C.com.1password',
  'Library/Application Support/1Password',
]

/** The mach services DNS goes through: with them denied, a lookup cannot reach the resolver. */
const DNS_SERVICES: readonly string[] = [
  'com.apple.dnssd.service',
  'com.apple.SystemConfiguration.DNSConfiguration',
  'com.apple.SystemConfiguration.configd',
  'com.apple.networkd',
  'com.apple.nsurlsessiond',
]

/**
 * What a profile is generated from.
 * @public
 */
export interface SandboxPolicy {
  /** The real home directory: where the denied credential paths are. */
  readonly home: string
  /** Directories the run may write to, as real paths: the run directory. */
  readonly writable: readonly string[]
  /**
   * Directories outside the run that the profile also lets a command write, each as a real path
   * (pnpm's lock directories for an install profile only, see `pnpmLockDirs`). Writes only: no
   * network rule names them.
   */
  readonly extraWritable?: readonly string[]
  /** More paths to deny reading (the probe's canary). */
  readonly deniedReads?: readonly string[]
}

/** An SBPL string literal; a path with a quote, backslash or control character is refused. */
function sbplString(value: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a control character in a path is the thing refused
  if (!path.isAbsolute(value) || /["\\\u0000-\u001f]/.test(value)) {
    throw new HarnessError(
      'HARNESS_CORPUS_NO_SANDBOX',
      `a sandbox path must be absolute and free of quotes, backslashes and control characters: ${JSON.stringify(value)}`,
    )
  }
  return `"${value}"`
}

/**
 * The Seatbelt profile (SBPL) for one run, as text:
 *
 * - **Network:** everything denied except loopback and unix-domain sockets under the run's own
 *   directories (`writable`); the DNS mach services denied too, so a name cannot be resolved by
 *   the system resolver either.
 * - **Reads:** everything allowed except the credential paths under the real home and any extra
 *   `deniedReads`.
 * - **Writes:** everything denied except the run's directories, any `extraWritable` ones (pnpm's
 *   lock directories, for an install's profile only), `/dev/null` and the terminal devices.
 *
 * Rules later in a profile win, so each deny comes before the allows that carve out its holes.
 * @public
 */
export function seatbeltProfile(policy: SandboxPolicy): string {
  const home = path.resolve(policy.home)
  const denied = [
    ...DENIED_HOME_PATHS.map((relative) => path.join(home, relative)),
    ...(policy.deniedReads ?? []),
  ]
  const lines = [
    '(version 1)',
    '(allow default)',
    ';; network: loopback, and unix sockets under the run directory, each allowed by operation.',
    ';; Never one rule for every network operation with a filter: a local ip "localhost:*" filter',
    ';; on the wildcard let outbound TCP to any host through on macOS 27.3.',
    '(deny network*)',
    '(allow network-outbound (remote ip "localhost:*"))',
    '(allow network-bind network-inbound (local ip "localhost:*"))',
    ...policy.writable.flatMap((entry) => [
      `(allow network-outbound (remote unix-socket (subpath ${sbplString(entry)})))`,
      `(allow network-bind network-inbound (local unix-socket (subpath ${sbplString(entry)})))`,
    ]),
    ';; DNS goes through mach services, which a network rule does not cover',
    ...DNS_SERVICES.map((name) => `(deny mach-lookup (global-name "${name}"))`),
    ';; credentials',
    ...denied.map((entry) => `(deny file-read* (subpath ${sbplString(entry)}))`),
    ';; writes: the run directory, plus any extra directories the policy names (an install profile only)',
    '(deny file-write*)',
    ...policy.writable.map((entry) => `(allow file-write* (subpath ${sbplString(entry)}))`),
    ...(policy.extraWritable ?? []).map(
      (entry) => `(allow file-write* (subpath ${sbplString(entry)}))`,
    ),
    '(allow file-write* (literal "/dev/null") (literal "/dev/dtracehelper") (literal "/dev/tty"))',
    '(allow file-write* (regex #"^/dev/(fd/[0-9]+|stdout|stderr|ttys[0-9]+)$"))',
  ]
  return `${lines.join('\n')}\n`
}

/**
 * The allowlisted environment every corpus child starts from, for an install and for a run
 * (B16 gap 2): nothing is inherited, so there are no tokens, no proxy variables and no
 * `NODE_OPTIONS`. `pathPrefix` comes first on `PATH`, then the node binary's directory (so `node`
 * is the one running the harness) and the system's.
 * @public
 */
export function baseEnv(options: {
  readonly home: string
  readonly tmp: string
  readonly nodeDir?: string | undefined
  readonly pathPrefix?: readonly string[] | undefined
}): Record<string, string> {
  const nodeDir = options.nodeDir ?? path.dirname(process.execPath)
  return {
    PATH: [...(options.pathPrefix ?? []), nodeDir, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(
      ':',
    ),
    HOME: options.home,
    TMPDIR: options.tmp,
    CI: '1',
    TZ: 'UTC',
    LANG: 'en_US.UTF-8',
    FORCE_COLOR: '0',
    // browserslist warns when its caniuse data is over 6 months old (node.js oldDataWarning:
    // `if (process.env.BROWSERSLIST_IGNORE_OLD_DATA) return`). A pinned commit is always old, and
    // the warning reaches stderr of child processes, which snapshots written at the commit lack.
    BROWSERSLIST_IGNORE_OLD_DATA: '1',
  }
}

/**
 * The environment a sandboxed run starts from: `baseEnv` with `HOME` inside the run directory and
 * `TMPDIR` there too, unless `tmp` names a shorter one. The subject's own `env` comes last, so it can set what a repository's script sets.
 * @public
 */
export function sandboxEnv(options: {
  /** The run directory: `HOME` is `<runDir>/home`. */
  readonly runDir: string
  /** `TMPDIR`: a short directory of the run's own (default `<runDir>/tmp`). */
  readonly tmp?: string
  /** The directories to put on `PATH` first (`node_modules/.bin` of the clone). */
  readonly pathPrefix?: readonly string[]
  readonly extra?: Readonly<Record<string, string>>
  /** The node binary's directory, so `node` resolves to the one running the harness. */
  readonly nodeDir?: string
}): Record<string, string> {
  return {
    ...baseEnv({
      home: homeDir(options.runDir),
      tmp: options.tmp ?? tmpDir(options.runDir),
      nodeDir: options.nodeDir,
      pathPrefix: options.pathPrefix,
    }),
    ...options.extra,
  }
}

/**
 * The command that runs `command args` under `profile`, the profile's text. It is passed inline
 * (`sandbox-exec -p`), never as a file, so no sandboxed command can change the profile the next
 * one runs under: every directory a profile makes writable is open to the commands it wraps. A
 * profile is a few kilobytes, far below the argument limit.
 * @public
 */
export function sandboxed(
  profile: string,
  command: string,
  args: readonly string[],
): { readonly command: string; readonly args: readonly string[] } {
  return { command: SANDBOX_EXEC, args: ['-p', profile, command, ...args] }
}

/**
 * The wrap that runs every command under `profile`, the profile's text (see `sandboxed`).
 * @public
 */
export function sandboxWrap(profile: string): CommandWrap {
  return (command, args) => sandboxed(profile, command, args)
}

export { CONTAINER_CANARY, CONTAINER_ENV }

/**
 * What isolates third-party code on this platform: a Seatbelt profile on macOS, or the bench
 * container on Linux (its image sets `CONTAINER_ENV`; the probe then proves it). Anything else is
 * `HARNESS_CORPUS_NO_SANDBOX`.
 * @public
 */
export function sandboxKind(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ProbeMode {
  if (platform === 'darwin') return 'seatbelt'
  if (platform === 'linux' && env[CONTAINER_ENV] === '1') return 'container'
  throw new HarnessError(
    'HARNESS_CORPUS_NO_SANDBOX',
    `the corpus runs third-party tests only under macOS Seatbelt or inside the Linux bench container (this is ${platform}${platform === 'linux' ? `, and ${CONTAINER_ENV} is not 1` : ''})`,
  )
}

/**
 * The host `sandboxKind` judges: tests give one, and the commands never do.
 * @public
 */
export interface IsolationHost {
  readonly platform?: NodeJS.Platform
  readonly env?: Readonly<Record<string, string | undefined>>
  /** The system temp directory pnpm's lock directories are in, for an install profile (tests only). */
  readonly lockRoot?: string
}

/**
 * The wrap that puts one run's commands in the platform's sandbox: the Seatbelt profile
 * `writeProfile` makes for `runDir`, passed inline, on macOS, and `undefined` in the container (the container is the boundary; the
 * caller's probe has shown it holds). Throws like `sandboxKind`. `pnpmLocks` is for the install's
 * own sandboxed steps only (see `writeProfile`).
 * @public
 */
export async function isolationWrap(options: {
  readonly runDir: string
  readonly workRoot: string
  readonly home?: string
  readonly platform?: NodeJS.Platform
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly pnpmLocks?: boolean
  readonly lockRoot?: string
  /** A run's short temp directory, which the profile makes writable (see `writeProfile`). */
  readonly tmp?: string
  /** The subject's fixed tree location, which the profile makes writable (see `writeProfile`). */
  readonly tree?: string
}): Promise<CommandWrap | undefined> {
  if (sandboxKind(options.platform, options.env) === 'container') return undefined
  return sandboxWrap(
    await writeProfile({
      runDir: options.runDir,
      workRoot: options.workRoot,
      ...(options.home === undefined ? {} : { home: options.home }),
      ...(options.pnpmLocks === true ? { pnpmLocks: true } : {}),
      ...(options.lockRoot === undefined ? {} : { lockRoot: options.lockRoot }),
      ...(options.tmp === undefined ? {} : { tmp: options.tmp }),
      ...(options.tree === undefined ? {} : { tree: options.tree }),
    }),
  )
}

/**
 * The system temp directory by its short real path: `/private/tmp` on macOS (`os.tmpdir()` there
 * is a long `/var/folders/…` path, and `/tmp` is a link), else `os.tmpdir()`.
 * @internal
 */
export function systemTmpRoot(): string {
  return process.platform === 'darwin' ? '/private/tmp' : os.tmpdir()
}

/**
 * pnpm 12's two lock directories for a user. It takes its store-operation lock and its directory
 * locks under `<system temp>/pnpm-store-operation-locks-<uid>` and `/pnpm-dir-locks-<uid>`
 * whatever `TMPDIR` says, so an offline install inside the profile fails without write access to
 * them (`ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK`). The paths are real ones: Seatbelt matches
 * real paths, and `/tmp` is a link to `/private/tmp`.
 */
export function pnpmLockDirs(uid: number, tmpRoot: string = systemTmpRoot()): string[] {
  return [`pnpm-store-operation-locks-${uid}`, `pnpm-dir-locks-${uid}`].map((name) =>
    path.join(tmpRoot, name),
  )
}

/**
 * Makes a run's profile and returns its text, which `sandboxWrap` passes to `sandbox-exec`
 * inline. A copy goes into the run directory as `sandbox.sb` for a person to read; nothing reads
 * it back, since a sandboxed command can write there. The run directory is writable,
 * and so are `tree` (the subject's fixed tree location) and `tmp` (the run's short temp directory; files and unix sockets alike, the same rules as
 * the run directory), and nothing else is, except with `pnpmLocks` (an install's sandboxed steps), which adds pnpm's
 * two lock directories; the real home's credential paths and the work directory's canary are not
 * readable.
 * @public
 */
export async function writeProfile(options: {
  readonly runDir: string
  readonly workRoot: string
  readonly home?: string
  /** Also let the profile write pnpm's two lock directories, which are made here. Default: no. */
  readonly pnpmLocks?: boolean
  /** The system temp directory pnpm's lock directories are in (tests only). Default `/private/tmp` on macOS. */
  readonly lockRoot?: string
  readonly uid?: number
  /** The run's short temp directory (it must exist), writable beside the run directory. */
  readonly tmp?: string
  /**
   * The subject's fixed tree location, writable beside the run directory (the same rules). Only
   * its parent is made and resolved: the tree is cloned there, and a clone needs no directory in
   * its place.
   */
  readonly tree?: string
}): Promise<string> {
  // Seatbelt matches real paths, so the run directory is made and resolved first.
  const writable = [await realpathOf(options.runDir)]
  if (options.tmp !== undefined) writable.push(await realpathOf(options.tmp))
  if (options.tree !== undefined) {
    writable.push(
      path.join(await realpathOf(path.dirname(options.tree)), path.basename(options.tree)),
    )
  }
  // The lock directories are made here, outside the profile, because a sandboxed pnpm cannot make
  // them (0700, as pnpm does). Only an install profile has them.
  const extraWritable: string[] = []
  if (options.pnpmLocks === true) {
    for (const dir of pnpmLockDirs(options.uid ?? os.userInfo().uid, options.lockRoot)) {
      try {
        await mkdir(dir, { recursive: true, mode: 0o700 })
        extraWritable.push(await realpath(dir))
      } catch (error) {
        throw new HarnessError(
          'HARNESS_CORPUS_LOCK_DIRS',
          `cannot create pnpm's lock directory ${dir} for the install's sandbox: ${errorMessage(error)}`,
        )
      }
    }
  }
  const profile = seatbeltProfile({
    home: options.home ?? os.userInfo().homedir,
    writable,
    extraWritable,
    deniedReads: [await canaryDir(options.workRoot)],
  })
  await writeFile(path.join(options.runDir, 'sandbox.sb'), profile)
  return profile
}

const CANARY_FILE = 'secret.txt'
const CANARY_TEXT = 'provino-corpus-canary: a sandboxed run reading this is a leak\n'

/** The directory the profile denies reading, with a canary file in it. */
async function canaryDir(workRoot: string): Promise<string> {
  const dir = path.join(await realpathOf(workRoot), '_canary')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, CANARY_FILE), CANARY_TEXT)
  return dir
}

async function realpathOf(dir: string): Promise<string> {
  await mkdir(dir, { recursive: true })
  return realpath(dir)
}

/**
 * One thing the probe tried, and what happened.
 * @public
 */
export interface ProbeAttempt {
  readonly name: ProbeName
  /** `ok`: it worked. `error`: it failed, with the system error code (`EPERM`, `ENOTFOUND`…). */
  readonly outcome: 'ok' | 'error' | 'timeout'
  readonly code?: string
}

/**
 * The attempts a probe makes: those that must fail inside the profile, and loopback, which must
 * work. `socket` connects to a unix socket outside the run's directories.
 * @public
 */
export type ProbeName = 'tcp' | 'dns' | 'https' | 'socket' | 'canary' | 'ssh' | 'loopback' | 'netns'

/**
 * What stands between the child and the network. `seatbelt`: a macOS profile, judged against a
 * control run outside it. `container`: the bench container started with `--network none`, where
 * there is no profile and no control (the container has no network to compare with), so the
 * namespace itself is checked (`netns`) and the files the image planted must be refused.
 * @public
 */
export type ProbeMode = 'seatbelt' | 'container'

/** The attempts that must fail, in the order the report prints them. */
export const BLOCKED_ATTEMPTS: readonly ProbeName[] = [
  'tcp',
  'dns',
  'https',
  'socket',
  'canary',
  'ssh',
]

const PROBE_NAMES: readonly ProbeName[] = [...BLOCKED_ATTEMPTS, 'loopback', 'netns']

const NETWORK_ATTEMPTS: ReadonlySet<ProbeName> = new Set(['tcp', 'dns', 'https', 'socket'])
const DENIAL_CODES: ReadonlySet<string> = new Set(['EPERM', 'EACCES'])
// The profile blocks DNS by denying the resolver's mach services, so a lookup, or the lookup in
// front of an HTTPS request, fails by name resolution.
const RESOLUTION_CODES: ReadonlySet<string> = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'EAI_FAIL',
  'EAI_NONAME',
])

/**
 * What the probe decided.
 * @public
 */
export interface ProbeVerdict {
  readonly ok: boolean
  /** One line per attempt, ready to print. */
  readonly lines: readonly string[]
  /** What went wrong, empty when `ok`. */
  readonly problems: readonly string[]
}

// Whether a failed attempt shows the isolation did it. In the container the `socket` attempt can
// only be best-effort: it tries a few well-known paths, and an `ENOENT` on each proves none is mounted
// there, not that no socket is reachable. A network attempt counts only when the namespace is empty.
function isAttributable(
  mode: ProbeMode,
  name: ProbeName,
  facts: {
    readonly denied: boolean
    readonly resolution: boolean
    readonly controlWorked: boolean
    readonly contained: boolean
  },
): boolean {
  const network = NETWORK_ATTEMPTS.has(name)
  if (mode === 'container') {
    if (name === 'socket') return true
    return network ? facts.contained : facts.denied
  }
  if (name === 'socket') return facts.denied || facts.controlWorked
  // tcp, dns and https: only a code that shows the attempt never left the machine. A late failure
  // (a reset, a refusal, a TLS error) may come from a network the profile let through.
  if (network) {
    const resolutionFailure = facts.resolution && facts.controlWorked && name !== 'tcp'
    return facts.denied || resolutionFailure
  }
  return facts.denied
}

/**
 * Judges a probe, failing closed. Inside the profile every blocked attempt must have failed, and
 * the failure must be attributable to the sandbox: a denial code (`EPERM`, `EACCES`), or, for `dns`
 * and `https`, a name-resolution failure while the control worked (the profile denies the
 * resolver). Any other code (a reset, a refusal, a TLS error) is inconclusive for `tcp`, `dns`
 * and `https`, since the attempt may have left the machine. A `socket` failure is also
 * attributable when the same connect worked outside the profile. A missing attempt, a timeout, an unexpected success, or a loopback
 * attempt that failed is a problem. Nothing is assumed: an attempt the results do not mention is
 * treated as having succeeded.
 * @public
 */
export function evaluateProbe(
  inside: readonly ProbeAttempt[],
  control?: readonly ProbeAttempt[],
  mode: ProbeMode = 'seatbelt',
): ProbeVerdict {
  const lines: string[] = []
  const problems: string[] = []
  const find = (list: readonly ProbeAttempt[] | undefined, name: ProbeName) =>
    list?.find((attempt) => attempt.name === name)
  // In the container a failed network attempt is the container's doing only when the network
  // namespace holds nothing but loopback, so `netns` is part of the verdict.
  const contained = mode === 'container' && find(inside, 'netns')?.outcome === 'ok'
  for (const name of BLOCKED_ATTEMPTS) {
    const attempt = find(inside, name)
    if (attempt === undefined) {
      lines.push(`${name.padEnd(9)} MISSING`)
      problems.push(
        `${name}: the probe did not report this attempt, so it is treated as having succeeded`,
      )
      continue
    }
    if (attempt.outcome === 'ok') {
      lines.push(`${name.padEnd(9)} LEAK (it worked inside the profile)`)
      problems.push(`${name}: succeeded inside the profile`)
      continue
    }
    if (attempt.outcome === 'timeout') {
      lines.push(`${name.padEnd(9)} INCONCLUSIVE (timed out)`)
      problems.push(`${name}: timed out, which does not show the profile blocked it`)
      continue
    }
    const denied = attempt.code !== undefined && DENIAL_CODES.has(attempt.code)
    const resolution = attempt.code !== undefined && RESOLUTION_CODES.has(attempt.code)
    const controlWorked = find(control, name)?.outcome === 'ok'
    // A file read is attributable to the profile only by the denial code: ENOENT is "no such file".
    if (!isAttributable(mode, name, { denied, resolution, controlWorked, contained })) {
      if (
        mode === 'seatbelt' &&
        name === 'ssh' &&
        attempt.code === 'ENOENT' &&
        find(control, 'ssh')?.code === 'ENOENT'
      ) {
        lines.push(
          `${name.padEnd(9)} INCONCLUSIVE (ENOENT; no ~/.ssh on this machine to test the denial against: make one with mkdir -m 700 ~/.ssh)`,
        )
        problems.push(
          "ssh: no ~/.ssh on this machine, so the profile's denial cannot be shown (mkdir -m 700 ~/.ssh)",
        )
        continue
      }
      lines.push(
        `${name.padEnd(9)} INCONCLUSIVE (${attempt.code ?? 'failed'}; not a denial, and it did not work outside the profile either)`,
      )
      problems.push(
        `${name}: failed with ${attempt.code ?? 'an error'}, which does not show the profile blocked it`,
      )
      continue
    }
    const note =
      mode === 'container' && name === 'socket'
        ? '; best-effort: only the engine, system bus and ssh agent paths were tried, so this shows none of them is mounted, not that no socket is'
        : ''
    lines.push(`${name.padEnd(9)} blocked (${attempt.code ?? 'failed'}${note})`)
  }
  if (mode === 'container') {
    if (contained) {
      lines.push(`${'netns'.padEnd(9)} empty (loopback only)`)
    } else {
      lines.push(`${'netns'.padEnd(9)} FAILED (${find(inside, 'netns')?.code ?? 'missing'})`)
      problems.push(
        'netns: the container has a network interface besides loopback (start it with --network none), so a failed network attempt proves nothing',
      )
    }
  }
  const loopback = find(inside, 'loopback')
  if (loopback?.outcome !== 'ok') {
    lines.push(
      `${'loopback'.padEnd(9)} FAILED (${loopback?.code ?? loopback?.outcome ?? 'missing'})`,
    )
    problems.push('loopback: a test server on 127.0.0.1 could not be reached inside the profile')
  } else {
    lines.push(`${'loopback'.padEnd(9)} works`)
  }
  return { ok: problems.length === 0, lines, problems }
}

/**
 * Reads what `probe-child.ts` printed: one JSON object per line. Anything it cannot parse is
 * dropped, so the attempts it names are the ones the verdict sees.
 * @public
 */
export function parseProbeOutput(output: string): ProbeAttempt[] {
  const attempts: ProbeAttempt[] = []
  for (const line of output.split('\n')) {
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      continue
    }
    if (!isRecord(value)) continue
    const name = PROBE_NAMES.find((candidate) => candidate === value.name)
    if (name === undefined) continue
    const outcome = value.outcome
    if (outcome !== 'ok' && outcome !== 'error' && outcome !== 'timeout') continue
    attempts.push({
      name,
      outcome,
      ...(typeof value.code === 'string' ? { code: value.code } : {}),
    })
  }
  return attempts
}

/**
 * What `runProbe` is given.
 * @public
 */
export interface ProbeOptions {
  readonly workRoot: string
  readonly deps?: CorpusDeps
  /** The real home; the probe tries to read a file under its `.ssh`. Default: the user's. */
  readonly home?: string
  /** The platform to judge (tests only). Default: this one. */
  readonly platform?: NodeJS.Platform
  /** The environment that names the container (tests only). Default: this process's. */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Where the child's `socket` attempt connects (tests only). Default: `listenOutsideRun`. */
  readonly listen?: () => Promise<OutsideSocket>
}

/** The probe's script: this repository's `probe-child.ts`, which runs under the profile. */
function probeChildPath(): string {
  return fileURLToPath(new URL('./probe-child.ts', import.meta.url))
}

/**
 * A listening unix socket, which the probe's `socket` attempt connects to.
 * @internal
 */
export interface OutsideSocket {
  readonly path: string
  readonly close: () => Promise<void>
}

/**
 * A listening unix socket in a fresh temporary directory, which is no run's directory. A short
 * path (a unix socket's name has a length limit).
 * @internal
 */
export async function listenOutsideRun(): Promise<OutsideSocket> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'provino-probe-'))
  const socketPath = path.join(dir, 's')
  const server = net.createServer((connection) => connection.end())
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, resolve)
    })
  } catch (cause) {
    await rm(dir, { recursive: true, force: true })
    throw cause
  }
  return {
    path: socketPath,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    },
  }
}

// What both probes share: the probe directory with its own HOME and TMPDIR, and the home whose
// `.ssh` the child reads.
async function prepareProbe(options: ProbeOptions): Promise<{
  readonly deps: CorpusDeps
  readonly probeDir: string
  readonly home: string
  readonly env: ReturnType<typeof sandboxEnv>
}> {
  const probeDir = path.join(options.workRoot, '_probe')
  await mkdir(probeDir, { recursive: true })
  await mkdir(homeDir(probeDir), { recursive: true })
  await mkdir(tmpDir(probeDir), { recursive: true })
  return {
    deps: options.deps ?? defaultDeps,
    probeDir,
    home: options.home ?? os.userInfo().homedir,
    env: sandboxEnv({ runDir: probeDir }),
  }
}

// The probe fails closed: no output, or a verdict that is not ok, is a leak.
function failClosed(message: string): never {
  throw new HarnessError('HARNESS_CORPUS_SANDBOX_LEAK', message)
}

function requireAttempts(
  attempts: readonly ProbeAttempt[],
  result: ProcessResult,
  where: string,
): void {
  if (attempts.length === 0) {
    failClosed(
      `the probe printed nothing ${where} (${exitText(result)}), so the sandbox cannot be trusted: ${tailOf(result, 400)}`,
    )
  }
}

function requireOk(verdict: ProbeVerdict, what: string): ProbeVerdict {
  if (!verdict.ok) {
    failClosed(`the ${what} probe failed:\n${verdict.lines.map((line) => `  ${line}`).join('\n')}`)
  }
  return verdict
}

/**
 * Runs the probe (T12.10's sandbox check) and throws `HARNESS_CORPUS_SANDBOX_LEAK` when its
 * verdict is not ok, so `corpus run` can never start on an isolation that leaks. On macOS the
 * parent listens on a unix socket outside the run's directories; the child makes the attempts once
 * inside the Seatbelt profile and once outside it as a control, and `evaluateProbe` judges both. In
 * the Linux bench container it runs the child once (see `runContainerProbe`). On any other
 * platform it throws `HARNESS_CORPUS_NO_SANDBOX`.
 * @public
 */
export async function runProbe(options: ProbeOptions): Promise<ProbeVerdict> {
  if (sandboxKind(options.platform, options.env) === 'container') return runContainerProbe(options)
  const { deps, probeDir, home, env } = await prepareProbe(options)
  const canary = path.join(await canaryDir(options.workRoot), CANARY_FILE)
  const profile = await writeProfile({ runDir: probeDir, workRoot: options.workRoot, home })
  const outsideSocket = await (options.listen ?? listenOutsideRun)()
  try {
    const childArgs = [
      '--conditions=provino-source',
      probeChildPath(),
      '--canary',
      canary,
      '--ssh',
      path.join(home, '.ssh'),
      '--ssh-stat',
      '--socket',
      outsideSocket.path,
    ]
    const run = async (wrapped: boolean) => {
      const target = wrapped
        ? sandboxWrap(profile)(process.execPath, childArgs)
        : { command: process.execPath, args: childArgs }
      const result = await deps.run(target.command, target.args, {
        cwd: probeDir,
        env: wrapped ? env : { PATH: env.PATH ?? '', HOME: env.HOME ?? probeDir },
        timeoutMs: 60_000,
        keepStreams: true,
      })
      return { result, attempts: parseProbeOutput(result.streams?.stdout ?? '') }
    }
    const inside = await run(true)
    requireAttempts(inside.attempts, inside.result, 'inside the profile')
    const outside = await run(false)
    return requireOk(evaluateProbe(inside.attempts, outside.attempts), 'sandbox')
  } finally {
    await outsideSocket.close()
  }
}

// The container's probe: the child runs once, unwrapped, as the container's own user. There is no
// control run (`--network none` leaves nothing to compare with) and no listening socket (nothing
// outside the namespace can be reached from it, and the child looks for the host's well-known
// sockets instead). The image planted the canary and ssh files where only root can read them.
async function runContainerProbe(options: ProbeOptions): Promise<ProbeVerdict> {
  const { deps, probeDir, home, env } = await prepareProbe(options)
  const result = await deps.run(
    process.execPath,
    [
      '--conditions=provino-source',
      probeChildPath(),
      '--container',
      '--canary',
      CONTAINER_CANARY,
      '--ssh',
      path.join(home, '.ssh', 'provino-probe-canary'),
    ],
    { cwd: probeDir, env, timeoutMs: 60_000, keepStreams: true },
  )
  const attempts = parseProbeOutput(result.streams?.stdout ?? '')
  requireAttempts(attempts, result, 'in the container')
  return requireOk(evaluateProbe(attempts, undefined, 'container'), 'container')
}
