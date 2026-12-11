// T12.9's installer: a frozen install of one repository with its own package manager (DECISIONS
// D40: the package managers are manifest data; our scripts stay pnpm-only), scripts always off,
// every cache inside the work directory so nothing touches the user's global stores. Then the
// offline re-install: the `node_modules` trees are deleted and installed again with the network
// off, inside the sandbox, and the result must be the same tree, file for file.
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readdir, readlink, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { HarnessError } from '../errors.ts'
import { compareStrings, errorMessage, isRecord, readIfExists } from '../internal/guards.ts'
import type { CommandWrap, ProcessResult } from '../run-process.ts'
import { resolveRunnerPackage } from '../runner-package.ts'
import { corepackCommand } from './corepack.ts'
import { type CorpusDeps, defaultDeps, exitText, tailOf } from './deps.ts'
import { digestFile, diskUsageMb, readSrcMarker, rememberedEntries } from './fetch.ts'
import { checkCommittedLockfile, committedLockfile, defaultCorpusDir } from './files.ts'
import type { CorpusRepo } from './manifest.ts'
import { homeDir, type RepoPaths, repoPaths, tmpDir } from './paths.ts'
import { baseEnv, type IsolationHost, isolationWrap } from './sandbox.ts'

const INSTALL_TIMEOUT_MS = 30 * 60_000

/**
 * What an install records, in `<work>/<id>/install.json`.
 * @public
 */
export interface InstallRecord {
  readonly id: string
  readonly sha: string
  readonly packageManager: { readonly name: string; readonly version: string }
  /** The command, for a reader (the package manager's own, with flags). */
  readonly command: readonly string[]
  /** Milliseconds the install took (`local`). */
  readonly wallMs: number
  readonly installedAt: string
  /** A hash over every file under every `node_modules` in the tree. */
  readonly fingerprint: string
  readonly fingerprintFiles: number
  readonly diskMb?: number
  /** The runner version each subject resolves from its directory. */
  readonly runnerVersions: Readonly<Record<string, string>>
  /** The sha256 of the committed lockfile the install used, for a repository with an overlay. */
  readonly overlaySha256?: string
  /** The offline re-install, once it has succeeded: a failed one leaves no record at all. */
  readonly offline?: {
    readonly ok: true
    readonly wallMs: number
    readonly verifiedAt: string
    readonly fingerprint: string
  }
}

/** What the install runs: one command in one directory with one environment. */
export interface InstallPlan {
  /** What to spawn: the absolute path of `corepack` as found, or the bare name for a plan that only reads. */
  readonly command: string
  /** Whether `args` start with `<pm>@<version>` for `corepack` to run (every plan built here does). */
  readonly viaCorepack: boolean
  readonly args: readonly string[]
  readonly env: NodeJS.ProcessEnv
  readonly cwd: string
  /** `name@version`, for the record. */
  readonly manager: { readonly name: string; readonly version: string }
  /** The rc flags among `args` (Yarn classic only), which the rebuild repeats. */
  readonly rcArgs: readonly string[]
}

/** A repository's own root rc settings that its install still reads (see `readRepoRc`). */
export interface RepoRc {
  /** The root `.yarnrc`, when there is one. */
  readonly yarnrc?: string
  /** The root `.npmrc`'s plain `key=value` entries. */
  readonly npmrc: Readonly<Record<string, string>>
}

/**
 * The root `.yarnrc` (as a path) and `.npmrc` entries of an extracted tree. An entry is kept only
 * as a plain key (`package-lock`), since Yarn reads `npm_config_<key>` from the environment and
 * a scoped, registry-path or `${VAR}` entry has no such form.
 */
export async function readRepoRc(src: string): Promise<RepoRc> {
  const yarnrc = path.join(src, '.yarnrc')
  const npmrc: Record<string, string> = {}
  for (const line of ((await readIfExists(path.join(src, '.npmrc'))) ?? '').split(/\r?\n/)) {
    const match = /^\s*([A-Za-z][A-Za-z0-9-]*)\s*=\s*(.*?)\s*$/.exec(line)
    if (match?.[1] !== undefined && match[2] !== undefined && !match[2].includes('${')) {
      npmrc[match[1]] = match[2]
    }
  }
  const hasYarnrc = (await readIfExists(yarnrc)) !== undefined
  return hasYarnrc ? { yarnrc, npmrc } : { npmrc }
}

const PROXY_VARIABLES: readonly string[] = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
]

/**
 * The environment of an install: an allowlist, `HOME` and `TMPDIR` and every cache inside the
 * repository's work directory, scripts off. An online install passes the proxy variables through
 * (a Node tool needs `NODE_USE_ENV_PROXY=1` to use them); the offline one has none and tells each
 * tool the network is off.
 * @public
 */
export function installEnv(options: {
  readonly paths: RepoPaths
  readonly offline: boolean
  readonly inherited?: NodeJS.ProcessEnv | undefined
  readonly nodeDir?: string | undefined
}): NodeJS.ProcessEnv {
  const { paths, offline } = options
  const home = homeDir(paths.dir)
  const cache = paths.cache
  const env: NodeJS.ProcessEnv = {
    ...baseEnv({
      home,
      tmp: tmpDir(paths.dir),
      nodeDir: options.nodeDir,
    }),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    PNPM_HOME: path.join(home, 'pnpm'),
    npm_config_cache: path.join(cache, 'npm'),
    npm_config_userconfig: path.join(home, '.npmrc'),
    npm_config_globalconfig: path.join(home, '.npmglobalrc'),
    npm_config_ignore_scripts: 'true',
    npm_config_update_notifier: 'false',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    COREPACK_HOME: path.join(cache, 'corepack'),
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    COREPACK_ENABLE_AUTO_PIN: '0',
    // Corepack walks up from the repository to the nearest package.json with a packageManager
    // field, which can be this checkout's own, and refuses a manager that differs. Strict off runs
    // the manager the manifest pins (corepack 0.36.0 findProjectSpec: `=== '0'` sets transparent).
    COREPACK_ENABLE_STRICT: '0',
    YARN_GLOBAL_FOLDER: path.join(cache, 'yarn-global'),
    YARN_ENABLE_GLOBAL_CACHE: 'false',
    YARN_ENABLE_SCRIPTS: 'false',
    YARN_ENABLE_TELEMETRY: '0',
  }
  if (offline) {
    env.COREPACK_ENABLE_NETWORK = '0'
    env.YARN_ENABLE_NETWORK = 'false'
    env.npm_config_offline = 'true'
  } else {
    env.NODE_USE_ENV_PROXY = '1'
    for (const name of PROXY_VARIABLES) {
      const value = options.inherited?.[name]
      if (value !== undefined) env[name] = value
    }
  }
  return env
}

/** A flag the manifest gives the install must look like one: it goes straight into an argv. */
function checkedInstallArgs(repo: CorpusRepo): string[] {
  const args = [...(repo.install.args ?? [])]
  for (const arg of args) {
    if (!arg.startsWith('-')) {
      throw new HarnessError(
        'HARNESS_CORPUS_MANIFEST_INVALID',
        `${repo.id}: install.args "${arg}" is not a flag`,
      )
    }
  }
  return args
}

/**
 * The frozen-install command for a repository: its own package manager at the pinned version
 * through `corepack` (the version is manifest data, D40), `--frozen-lockfile`, `ci` or
 * `--immutable`, scripts off, the store and caches in the work directory.
 * @public
 */
export function installPlan(
  repo: CorpusRepo,
  options: {
    readonly workRoot: string
    readonly offline: boolean
    readonly inherited?: NodeJS.ProcessEnv | undefined
    readonly nodeDir?: string | undefined
    /** The `corepack` to spawn, found by `resolveCorepack` (default: the bare name). */
    readonly corepack?: string | undefined
    /** The repository's root rc settings (`readRepoRc`); only Yarn classic uses them. */
    readonly rc?: RepoRc | undefined
  },
): InstallPlan {
  const paths = repoPaths(options.workRoot, repo)
  const env = installEnv({
    paths,
    offline: options.offline,
    inherited: options.inherited,
    nodeDir: options.nodeDir,
  })
  const extra = checkedInstallArgs(repo)
  const offlineFlag = options.offline ? ['--offline'] : []
  const { name, version } = repo.install
  const classic = name === 'yarn' && version.startsWith('1.')
  // Yarn 1 reads rc files from the work dir up every parent, so a work dir under the real home
  // reaches ~/.npmrc (EPERM offline). --no-default-rc stops the walk; the repo's own root rc
  // files are passed back in, so online and offline read the same settings.
  const rcArgs = classic
    ? [
        '--no-default-rc',
        ...(options.rc?.yarnrc === undefined ? [] : ['--use-yarnrc', options.rc.yarnrc]),
      ]
    : []
  if (classic) {
    for (const [key, value] of Object.entries(options.rc?.npmrc ?? {})) {
      env[`npm_config_${key.replaceAll('-', '_')}`] ??= value
    }
  }
  const base = { env, cwd: paths.src, viaCorepack: true, rcArgs }
  const corepack = options.corepack ?? 'corepack'
  if (name === 'pnpm') {
    return {
      ...base,
      command: corepack,
      args: [
        `pnpm@${version}`,
        'install',
        '--frozen-lockfile',
        '--ignore-scripts',
        '--store-dir',
        path.join(paths.cache, 'pnpm-store'),
        ...offlineFlag,
        ...extra,
      ],
      manager: { name, version },
    }
  }
  if (name === 'npm') {
    return {
      ...base,
      command: corepack,
      args: [
        `npm@${version}`,
        'ci',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        ...offlineFlag,
        ...extra,
        // The repository's own .npmrc may say package-lock=false, which makes npm ignore the
        // committed file; after `extra`, so no manifest flag can undo it.
        ...(repo.install.overlay === undefined ? [] : ['--package-lock=true']),
      ],
      manager: { name, version },
    }
  }
  return {
    ...base,
    command: corepack,
    args: classic
      ? [
          `yarn@${version}`,
          'install',
          '--frozen-lockfile',
          '--ignore-scripts',
          '--non-interactive',
          ...rcArgs,
          '--cache-folder',
          path.join(paths.cache, 'yarn-classic'),
          ...offlineFlag,
          ...extra,
        ]
      : [`yarn@${version}`, 'install', '--immutable', ...extra],
    manager: { name, version },
  }
}

/** Files a package manager rewrites with a timestamp on every install: not part of the tree. */
const VOLATILE_NAMES: ReadonlySet<string> = new Set([
  '.modules.yaml',
  '.pnpm-workspace-state-v1.json',
  '.yarn-integrity',
  '.cache',
  '.vite',
  '.vite-temp',
])

/** The `node_modules` directories of a tree: the workspace root's and each package's. */
export async function findNodeModules(src: string): Promise<string[]> {
  const found: string[] = []
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      if (entry.name === 'node_modules') found.push(path.join(dir, entry.name))
      else if (entry.name !== '.git') await walk(path.join(dir, entry.name))
    }
  }
  await walk(src)
  return found.toSorted(compareStrings)
}

/**
 * The entries of the tarball under a `node_modules` (repository paths), and every directory above
 * them. Some repositories commit `node_modules` directories as test fixtures, and no install
 * makes them again, so `removeInstalled` leaves these alone. An index that lists files alone
 * still protects their directories, through `above`.
 */
interface Kept {
  readonly entries: ReadonlySet<string>
  readonly above: ReadonlySet<string>
}

const NO_KEPT: Kept = { entries: new Set(), above: new Set() }
const UNDER_NODE_MODULES = /(^|\/)node_modules(\/|$)/

function keptFrom(tarballEntries: ReadonlySet<string>): Kept {
  const entries = new Set<string>()
  const above = new Set<string>()
  for (const name of tarballEntries) {
    if (!UNDER_NODE_MODULES.test(name)) continue
    entries.add(name)
    for (let at = name.lastIndexOf('/'); at > 0; at = name.lastIndexOf('/', at - 1)) {
      if (above.has(name.slice(0, at))) break
      above.add(name.slice(0, at))
    }
  }
  return { entries, above }
}

/**
 * Deletes what an install put under the `node_modules` at `dir` and keeps the paths in `kept`;
 * with none, the whole directory goes in one `rm`. Only the directories above a kept entry are
 * walked.
 */
async function removeInstalled(dir: string, rel: string, kept: Kept = NO_KEPT): Promise<void> {
  if (!kept.entries.has(rel) && !kept.above.has(rel)) {
    await rm(dir, { recursive: true, force: true })
    return
  }
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const child = path.join(dir, entry.name)
    const childRel = `${rel}/${entry.name}`
    if (entry.isDirectory()) await removeInstalled(child, childRel, kept)
    else if (!kept.entries.has(childRel)) await rm(child, { force: true })
  }
}

/** How many files `fingerprintTree` reads at once: a `node_modules` has 100,000 of them. */
const FINGERPRINT_CONCURRENCY = 32

/** The fingerprint's lines as a file: one per line, the NUL separators written as tabs. */
export function fingerprintListing(lines: readonly string[]): string {
  return lines.map((line) => `${line.replaceAll('\0', '\t')}\n`).join('')
}

/** A listing line starts with its kind and a tab; a path with a newline in it continues on the next line. */
const LISTING_START = /^[dfl]\t/

/** The recorded listing's entries: lines, with a path's own newline joined back to its entry. */
function listingEntries(recorded: string): string[] {
  const entries: string[] = []
  // The listing ends each entry with a newline, so the text's last one ends the last entry.
  for (const line of (recorded.endsWith('\n') ? recorded.slice(0, -1) : recorded).split('\n')) {
    if (LISTING_START.test(line) || entries.length === 0) entries.push(line)
    else entries[entries.length - 1] += `\n${line}`
  }
  return entries.filter((entry) => entry !== '')
}

/** How many differing paths an error message names. */
const MAX_NAMED_DIFFS = 20

/**
 * Which paths differ between the recorded listing and the fresh one, as message text: up to
 * `MAX_NAMED_DIFFS` removed, added and changed paths (relative to `src`), then how many more.
 * Entries are compared whole, as the listing writes them, so a path with trailing whitespace, a
 * tab or a newline is not reported as changed when it did not change.
 */
export function describeFingerprintDiff(recorded: string, current: readonly string[]): string {
  const now = new Map(current.map((line) => [fingerprintListing([line]).slice(0, -1), line]))
  const before = listingEntries(recorded)
  const recordedSet = new Set(before)
  const added = [...now].filter(([entry]) => !recordedSet.has(entry))
  const pathOf = (line: string): string => line.split('\0')[1] ?? ''
  const diffs: string[] = []
  const paired = new Set<string>()
  for (const entry of before) {
    if (now.has(entry)) continue
    // The same path with another kind, size, digest or link text is a change, not a removal.
    const match = added.find(([text]) => {
      const file = pathOf(now.get(text) ?? '')
      const rest = entry.slice(2)
      return rest === file || rest.startsWith(`${file}\t`)
    })
    if (match === undefined) diffs.push(`removed ${entry.split('\t')[1] ?? ''}`)
    else {
      paired.add(match[0])
      diffs.push(`changed ${pathOf(match[1])}`)
    }
  }
  for (const [text, line] of added) if (!paired.has(text)) diffs.push(`added ${pathOf(line)}`)
  const named = diffs.slice(0, MAX_NAMED_DIFFS).join('\n')
  const more = diffs.length - MAX_NAMED_DIFFS
  return more > 0 ? `${named}\n... and ${more} more` : named
}

/**
 * A hash over every directory, file (size and content) and symbolic link (target) under every
 * `node_modules` in the tree, volatile files aside. Two installs that give the same tree give the
 * same hash; the offline re-install must reproduce it. The tree is listed first, then its files
 * and links are read `concurrency` at a time.
 * @public
 */
export async function fingerprintTree(
  src: string,
  options: {
    readonly concurrency?: number
    /** Reads one file's size and sha256 (tests count what is open at once). */
    readonly digestFile?: (
      file: string,
    ) => Promise<{ readonly size: number; readonly sha256: string }>
  } = {},
): Promise<{
  readonly hash: string
  readonly files: number
  /** Every entry's line, sorted: `kind\0path` plus size and sha256 (files) or target (links). */
  readonly lines: readonly string[]
}> {
  const digest = options.digestFile ?? digestFile
  const lines: string[] = []
  const reads: (() => Promise<void>)[] = []
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (VOLATILE_NAMES.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      const relative = path.relative(src, full)
      if (entry.isSymbolicLink()) {
        reads.push(async () => {
          lines.push(`l\0${relative}\0${await readlink(full)}`)
        })
      } else if (entry.isDirectory()) {
        lines.push(`d\0${relative}`)
        await walk(full)
      } else if (entry.isFile()) {
        reads.push(async () => {
          const { size, sha256 } = await digest(full)
          lines.push(`f\0${relative}\0${size}\0${sha256}`)
        })
      }
    }
  }
  for (const dir of await findNodeModules(src)) await walk(dir)
  let next = 0
  const worker = async (): Promise<void> => {
    for (let read = reads[next++]; read !== undefined; read = reads[next++]) await read()
  }
  await Promise.all(
    Array.from({ length: Math.max(1, options.concurrency ?? FINGERPRINT_CONCURRENCY) }, worker),
  )
  const sorted = lines.toSorted(compareStrings)
  const hash = createHash('sha256')
  for (const line of sorted) hash.update(`${line}\n`)
  return { hash: hash.digest('hex'), files: sorted.length, lines: sorted }
}

async function prepareDirs(paths: RepoPaths): Promise<void> {
  for (const dir of [homeDir(paths.dir), tmpDir(paths.dir), paths.cache]) {
    await mkdir(dir, { recursive: true })
  }
  // This repository's root `package.json` says `"type": "module"`, and Node reads every `.js`
  // below it that way, including a package manager corepack unpacks into the cache (Yarn 4's
  // `yarn.js` is CommonJS and fails with "Dynamic require of util"). A package.json of the cache's
  // own stops the lookup there.
  await writeFile(
    path.join(paths.cache, 'package.json'),
    `${JSON.stringify({ private: true, type: 'commonjs' })}\n`,
  )
}

async function srcMustExist(repo: CorpusRepo, paths: RepoPaths): Promise<void> {
  if ((await readSrcMarker(paths)) !== repo.sha) {
    throw new HarnessError(
      'HARNESS_CORPUS_NOT_INSTALLED',
      `${repo.id}: no extracted tree at ${repo.sha}; run "corpus fetch ${repo.id}" first`,
    )
  }
}

/** The runner version each subject resolves from its own directory, and the mismatches. */
async function runnerVersions(
  repo: CorpusRepo,
  paths: RepoPaths,
): Promise<{ versions: Record<string, string>; problems: string[] }> {
  const versions: Record<string, string> = {}
  const problems: string[] = []
  for (const subject of repo.subjects) {
    try {
      const found = resolveRunnerPackage(subject.runner, path.join(paths.src, subject.cwd))
      versions[subject.id] = found.version
      if (found.version !== subject.runnerVersion) {
        problems.push(
          `${subject.id}: ${subject.runner} ${found.version} is installed, the manifest says ${subject.runnerVersion}`,
        )
      }
    } catch (error) {
      problems.push(`${subject.id}: ${errorMessage(error)}`)
    }
  }
  return { versions, problems }
}

async function runInstall(
  plan: InstallPlan,
  deps: CorpusDeps,
  wrap?: CommandWrap,
): Promise<Pick<ProcessResult, 'wallMs' | 'output' | 'exitCode' | 'signal' | 'timedOut'>> {
  const spawned = plan.viaCorepack
    ? corepackCommand(plan.command, plan.args)
    : { command: plan.command, args: plan.args }
  const target = wrap === undefined ? spawned : wrap(spawned.command, spawned.args)
  const result = await deps.run(target.command, target.args, {
    cwd: plan.cwd,
    env: plan.env,
    timeoutMs: INSTALL_TIMEOUT_MS,
    tailChars: 6_000,
  })
  if (result.timedOut) {
    throw new HarnessError(
      'HARNESS_CORPUS_INSTALL_FAILED',
      `${plan.viaCorepack ? 'corepack' : plan.command} ${plan.args.slice(0, 3).join(' ')} timed out after ${INSTALL_TIMEOUT_MS} ms`,
    )
  }
  return result
}

const REGISTRY = 'https://registry.npmjs.org/'

/**
 * The entries of a generated lockfile that do not come from the registry: a git, tarball or
 * `file:` spec, whose bytes the pinned `--before` date can't fix. A workspace member and a link
 * to one are the repository's own.
 */
function nonRegistryEntries(lockText: string, id: string): string[] {
  let lock: unknown
  try {
    lock = JSON.parse(lockText)
  } catch (cause) {
    throw new HarnessError(
      'HARNESS_CORPUS_INSTALL_FAILED',
      `${id}: npm wrote a lockfile that is not JSON`,
      {
        cause,
      },
    )
  }
  const packages = isRecord(lock) && isRecord(lock.packages) ? lock.packages : {}
  const found: string[] = []
  for (const [key, entry] of Object.entries(packages)) {
    if (key === '' || !isRecord(entry)) continue
    if (entry.link === true) {
      const target = entry.resolved
      const own =
        typeof target === 'string' && !target.startsWith('..') && !target.includes('node_modules/')
      if (!own) found.push(`${key} (link to ${String(target)})`)
    } else if (typeof entry.resolved === 'string' && !entry.resolved.startsWith(REGISTRY)) {
      found.push(`${key} (${entry.resolved})`)
    }
  }
  return found
}

/**
 * Writes the lockfile of a repository that commits none, to `<corpus dir>/<id>/<lockfile>`: its
 * own npm at the pinned version, through corepack, `install --package-lock-only --ignore-scripts
 * --before=<overlay.before>`, so the versions are the ones the registry had at the pinned commit
 * and no package's code or script runs. Nothing but the public registry is read: the user and
 * global npm config are empty files, the repository's own `.npmrc` is set aside while npm runs, and
 * a lockfile that names a package from anywhere else is refused. It needs the extracted tree
 * (`corpus fetch`) and refuses a repository that is installed (`corpus clean` it first), because
 * the installed tree's lockfile is the one `npm ci` used. Returns the file's path; the caller
 * records its sha256 in the manifest.
 * @public
 */
export async function lockRepo(
  repo: CorpusRepo,
  options: {
    readonly workRoot: string
    readonly corpusDir?: string
    readonly deps?: CorpusDeps
    readonly inherited?: NodeJS.ProcessEnv
  },
): Promise<string> {
  const deps = options.deps ?? defaultDeps
  const { lockfile, overlay } = repo.install
  const target = committedLockfile(repo, options.corpusDir)
  if (overlay === undefined || lockfile === undefined || target === undefined) {
    throw new HarnessError(
      'HARNESS_CORPUS_INSTALL_FAILED',
      `${repo.id}: its manifest entry has no install.overlay, so its lockfile is not committed here`,
    )
  }
  const paths = repoPaths(options.workRoot, repo)
  await srcMustExist(repo, paths)
  if ((await readIfExists(paths.installRecord)) !== undefined) {
    throw new HarnessError(
      'HARNESS_CORPUS_INSTALL_FAILED',
      `${repo.id}: it is installed, and its tree holds the lockfile \`npm ci\` used; run "corpus clean ${repo.id}" first`,
    )
  }
  await prepareDirs(paths)
  const plan = installPlan(repo, {
    workRoot: options.workRoot,
    offline: false,
    inherited: options.inherited,
    corepack: await deps.resolveCorepack(),
  })
  const userconfig = path.join(paths.dir, 'lock.npmrc')
  const globalconfig = path.join(paths.dir, 'lock.global.npmrc')
  await writeFile(userconfig, '')
  await writeFile(globalconfig, '')
  const generated = path.join(paths.src, lockfile)
  // Start from nothing: a lockfile left by an earlier run would pin what this must re-resolve.
  await rm(generated, { force: true })
  const locking: InstallPlan = {
    ...plan,
    args: [
      `npm@${repo.install.version}`,
      'install',
      ...checkedInstallArgs(repo),
      // After the manifest's own flags, so none of them can change what is resolved.
      '--package-lock-only',
      '--ignore-scripts',
      '--package-lock=true',
      '--no-audit',
      '--no-fund',
      `--before=${overlay.before}`,
      `--registry=${REGISTRY}`,
      `--userconfig=${userconfig}`,
      `--globalconfig=${globalconfig}`,
    ],
  }
  const npmrc = path.join(paths.src, '.npmrc')
  const aside = `${npmrc}.provino-aside`
  const hadNpmrc = (await readIfExists(npmrc)) !== undefined
  if (hadNpmrc) await rename(npmrc, aside)
  let result: Awaited<ReturnType<typeof runInstall>>
  try {
    result = await runInstall(locking, deps)
  } finally {
    if (hadNpmrc) await rename(aside, npmrc)
  }
  if (result.exitCode !== 0) {
    throw new HarnessError(
      'HARNESS_CORPUS_INSTALL_FAILED',
      `${repo.id}: npm ${exitText(result)} while locking:\n${tailOf(result, 1500)}`,
    )
  }
  const text = await readIfExists(generated)
  if (text === undefined) {
    throw new HarnessError(
      'HARNESS_CORPUS_INSTALL_FAILED',
      `${repo.id}: npm exited 0 but wrote no ${lockfile}`,
    )
  }
  const foreign = nonRegistryEntries(text, repo.id)
  if (foreign.length > 0) {
    await rm(generated, { force: true })
    throw new HarnessError(
      'HARNESS_CORPUS_INSTALL_FAILED',
      `${repo.id}: the lockfile names ${foreign.length} package(s) from outside the registry, which a date can't pin: ${foreign.slice(0, 5).join(', ')}`,
    )
  }
  await mkdir(path.dirname(target), { recursive: true })
  await copyFile(generated, target)
  await rm(generated, { force: true })
  return target
}

/** Puts the committed lockfile of a repository with an `overlay` into its extracted tree, once it checks out. */
async function copyCommittedLockfile(
  repo: CorpusRepo,
  paths: RepoPaths,
  corpusDir: string,
): Promise<void> {
  const committed = await checkCommittedLockfile(repo, corpusDir)
  const { lockfile } = repo.install
  if (committed === undefined || lockfile === undefined) return
  const target = path.join(paths.src, lockfile)
  await mkdir(path.dirname(target), { recursive: true })
  await copyFile(committed, target)
}

/**
 * Installs a repository's dependencies: the frozen install with scripts off, then the
 * repository's `rebuild` list (scripts on for those packages only), then a check that each
 * subject's runner is the version the manifest names. The tree's fingerprint, the wall time and the
 * disk used are written to `install.json`. Run it online (an agent may, with the registry's hosts
 * allowed); `reinstallOffline` is the part that needs the sandbox.
 * @public
 */
export async function installRepo(
  repo: CorpusRepo,
  options: {
    readonly workRoot: string
    readonly deps?: CorpusDeps
    readonly inherited?: NodeJS.ProcessEnv
    /** Where committed lockfiles are (default: `packages/harness/corpus/`). */
    readonly corpusDir?: string
    /** What isolates the run: the platform and environment to judge (tests only). Default: this host's. */
    readonly isolation?: IsolationHost
    readonly now?: () => Date
  },
): Promise<InstallRecord> {
  const deps = options.deps ?? defaultDeps
  const paths = repoPaths(options.workRoot, repo)
  if (repo.install.lockfile === undefined) {
    throw new HarnessError(
      'HARNESS_CORPUS_INSTALL_FAILED',
      `${repo.id}: the repository commits no lockfile, so there is nothing to freeze; the bundle that installs it decides how to pin its dependencies`,
    )
  }
  await srcMustExist(repo, paths)
  await copyCommittedLockfile(repo, paths, options.corpusDir ?? defaultCorpusDir())
  await prepareDirs(paths)
  const plan = installPlan(repo, {
    workRoot: options.workRoot,
    offline: false,
    inherited: options.inherited,
    corepack: await deps.resolveCorepack(),
    rc: await readRepoRc(paths.src),
  })
  const started = (options.now ?? (() => new Date()))()
  const installed = await runInstall(plan, deps)
  if (installed.exitCode !== 0) {
    throw new HarnessError(
      'HARNESS_CORPUS_INSTALL_FAILED',
      `${repo.id}: ${plan.manager.name} ${exitText(installed)}:\n${tailOf(installed, 1500)}`,
    )
  }
  // The rebuilds run the packages' own install scripts, so they run under the sandbox (a repository
  // with none needs no profile, and the install itself needs the network).
  const rebuildWrap =
    (repo.rebuild ?? []).length === 0
      ? undefined
      : await isolationWrap({
          runDir: paths.dir,
          workRoot: options.workRoot,
          pnpmLocks: true,
          ...options.isolation,
        })
  const wallMs = installed.wallMs + (await rebuildPackages(repo, plan, deps, rebuildWrap))
  const { versions, problems } = await runnerVersions(repo, paths)
  if (problems.length > 0) {
    throw new HarnessError(
      'HARNESS_CORPUS_INSTALL_FAILED',
      `${repo.id}: the installed runners differ from the manifest:\n${problems.join('\n')}`,
    )
  }
  const fingerprint = await fingerprintTree(paths.src)
  const diskMb = await diskUsageMb(paths.dir, deps, plan.env)
  const record: InstallRecord = {
    id: repo.id,
    sha: repo.sha,
    packageManager: plan.manager,
    command: [plan.viaCorepack ? 'corepack' : plan.command, ...plan.args],
    wallMs,
    installedAt: started.toISOString(),
    fingerprint: fingerprint.hash,
    fingerprintFiles: fingerprint.files,
    ...(diskMb === undefined ? {} : { diskMb }),
    runnerVersions: versions,
    ...(repo.install.overlay === undefined ? {} : { overlaySha256: repo.install.overlay.sha256 }),
  }
  await writeFile(paths.installFiles, fingerprintListing(fingerprint.lines))
  await writeFile(paths.installRecord, `${JSON.stringify(record, null, 2)}\n`)
  return record
}

/**
 * Rebuilds each of the repository's `rebuild` packages with its scripts on, and returns the
 * milliseconds that took. Both installs run it, so their trees (and fingerprints) agree.
 */
async function rebuildPackages(
  repo: CorpusRepo,
  plan: InstallPlan,
  deps: CorpusDeps,
  wrap?: CommandWrap,
): Promise<number> {
  let wallMs = 0
  for (const pkg of repo.rebuild ?? []) {
    const result = await runInstall(rebuildPlan(plan, pkg), deps, wrap)
    wallMs += result.wallMs
    if (result.exitCode !== 0) {
      throw new HarnessError(
        'HARNESS_CORPUS_INSTALL_FAILED',
        `${repo.id}: rebuilding ${pkg} ${exitText(result)}:\n${tailOf(result, 1500)}`,
      )
    }
  }
  return wallMs
}

/** The command that rebuilds one package with its scripts on (`pnpm rebuild`, `npm rebuild`, `yarn rebuild`). */
function rebuildPlan(plan: InstallPlan, pkg: string): InstallPlan {
  const env: NodeJS.ProcessEnv = {
    ...plan.env,
    npm_config_ignore_scripts: 'false',
    YARN_ENABLE_SCRIPTS: 'true',
  }
  return { ...plan, env, args: rebuildArgs(plan, pkg) }
}

function rebuildArgs(plan: InstallPlan, pkg: string): string[] {
  const first = plan.args[0]
  // `corepack <pm>@<version>` then the subcommand; npm without a pin runs `npm` itself.
  return plan.viaCorepack && first !== undefined
    ? [first, 'rebuild', pkg, ...plan.rcArgs]
    : ['rebuild', pkg]
}

/**
 * The offline re-install (T12.9: "frozen install, network off afterwards"): deletes every
 * `node_modules` in the tree, then runs the frozen install again with `--offline` inside the
 * sandbox, and checks the tree has the recorded fingerprint. Only the package manager's caches
 * can serve it, so it proves the first install left nothing to fetch. On success it writes the
 * outcome back into `install.json`; on any failure it throws and leaves no record, so the
 * repository counts as not installed. The caller probes the sandbox first.
 * @public
 */
export async function reinstallOffline(
  repo: CorpusRepo,
  options: {
    readonly workRoot: string
    readonly deps?: CorpusDeps
    /** What isolates the run: the platform and environment to judge (tests only). Default: this host's. */
    readonly isolation?: IsolationHost
    readonly now?: () => Date
    /** Where a notice goes. Default: a line on stderr. */
    readonly log?: (line: string) => void
  },
): Promise<NonNullable<InstallRecord['offline']>> {
  const deps = options.deps ?? defaultDeps
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`))
  const paths = repoPaths(options.workRoot, repo)
  await srcMustExist(repo, paths)
  const recorded = await readInstallRecord(repo, options.workRoot)
  if (recorded === undefined) {
    throw new HarnessError(
      'HARNESS_CORPUS_NOT_INSTALLED',
      `${repo.id}: no install record at ${repo.sha.slice(0, 12)}; run "corpus install ${repo.id}" first`,
    )
  }
  await prepareDirs(paths)
  const plan = installPlan(repo, {
    workRoot: options.workRoot,
    offline: true,
    corepack: await deps.resolveCorepack(),
    rc: await readRepoRc(paths.src),
  })
  const wrap = await isolationWrap({
    runDir: paths.dir,
    workRoot: options.workRoot,
    pnpmLocks: true,
    ...options.isolation,
  })
  // From here the trees are going: the repository counts as not installed until the re-install
  // has given them back. Any failure from here on (the install, a rebuild, another tree) leaves no
  // record, so `corpus run` refuses the repository instead of running on what is left.
  await rm(paths.installRecord, { force: true })
  // Only what the install produced: a file the tarball holds under a `node_modules` stays.
  const tarballEntries = await rememberedEntries(paths.tarball)
  if (tarballEntries === undefined) {
    log(
      `${repo.id}: no tarball index on disk for this commit, so committed node_modules files are not protected for this re-install; run "corpus fetch ${repo.id}" first to protect them`,
    )
  }
  const kept = tarballEntries === undefined ? NO_KEPT : keptFrom(tarballEntries)
  for (const dir of await findNodeModules(paths.src)) {
    await removeInstalled(dir, path.relative(paths.src, dir).split(path.sep).join('/'), kept)
  }
  const result = await runInstall(plan, deps, wrap)
  // The first install ran the same rebuilds before it recorded its fingerprint.
  const rebuildMs = result.exitCode === 0 ? await rebuildPackages(repo, plan, deps, wrap) : 0
  const after = await fingerprintTree(paths.src)
  if (result.exitCode !== 0 || after.hash !== recorded.fingerprint) {
    const listing = result.exitCode === 0 ? await readIfExists(paths.installFiles) : undefined
    const named =
      listing === undefined
        ? ''
        : `\nChanged paths:\n${describeFingerprintDiff(listing, after.lines)}`
    throw new HarnessError(
      'HARNESS_CORPUS_INSTALL_FAILED',
      result.exitCode === 0
        ? `${repo.id}: the offline re-install gave another tree (${after.hash.slice(0, 12)}, expected ${recorded.fingerprint.slice(0, 12)}); a file under node_modules changed, so the repository is not installed; run "corpus install ${repo.id}" again.${named}`
        : `${repo.id}: the offline re-install ${exitText(result)}:\n${tailOf(result, 1500)}\nthe repository is not installed; run "corpus install ${repo.id}" again.`,
    )
  }
  const outcome = {
    ok: true,
    wallMs: result.wallMs + rebuildMs,
    verifiedAt: (options.now ?? (() => new Date()))().toISOString(),
    fingerprint: after.hash,
  } as const
  await writeFile(
    paths.installRecord,
    `${JSON.stringify({ ...recorded, offline: outcome }, null, 2)}\n`,
  )
  return outcome
}

/**
 * Why a repository with no install record (`readInstallRecord` gave `undefined`) can't run, and
 * what to do: one message for every command that needs the install.
 * @public
 */
export function notInstalledMessage(repo: Pick<CorpusRepo, 'id' | 'sha'>): string {
  return `${repo.id}: not installed at ${repo.sha.slice(0, 12)} in the corpus work directory ($PROVINO_CORPUS_DIR, else .refs/corpus; no install record for this commit); run "corpus fetch ${repo.id}" and "corpus install ${repo.id}" first`
}

/**
 * Reads a repository's `install.json`, or `undefined` if it has none, it is malformed, or it is
 * not of the pinned commit: a record whose `sha` differs from the manifest's, or whose extracted
 * tree (`src.sha`) is another commit's, describes a tree that is gone, so the repository counts
 * as not installed. So does a record made from another committed lockfile than the manifest's
 * overlay names.
 * @public
 */
export async function readInstallRecord(
  repo: Pick<CorpusRepo, 'id' | 'sha' | 'install'>,
  workRoot: string,
): Promise<InstallRecord | undefined> {
  const paths = repoPaths(workRoot, repo)
  const text = await readIfExists(paths.installRecord)
  if (text === undefined) return undefined
  const record = asInstallRecord(JSON.parse(text))
  if (record?.sha !== repo.sha || (await readSrcMarker(paths)) !== repo.sha) return undefined
  if (record.overlaySha256 !== repo.install.overlay?.sha256) return undefined
  return record
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') return undefined
    out[key] = item
  }
  return out
}

/** An `install.json`'s content as an `InstallRecord`, or `undefined` if a field is wrong. */
function asInstallRecord(value: unknown): InstallRecord | undefined {
  if (!isRecord(value)) return undefined
  const manager = value.packageManager
  const offline = value.offline
  const runnerVersions = stringRecord(value.runnerVersions)
  if (
    typeof value.id !== 'string' ||
    typeof value.sha !== 'string' ||
    !isRecord(manager) ||
    typeof manager.name !== 'string' ||
    typeof manager.version !== 'string' ||
    !Array.isArray(value.command) ||
    !value.command.every((part): part is string => typeof part === 'string') ||
    typeof value.wallMs !== 'number' ||
    typeof value.installedAt !== 'string' ||
    typeof value.fingerprint !== 'string' ||
    typeof value.fingerprintFiles !== 'number' ||
    runnerVersions === undefined
  ) {
    return undefined
  }
  const offlineRecord =
    isRecord(offline) &&
    offline.ok === true &&
    typeof offline.wallMs === 'number' &&
    typeof offline.verifiedAt === 'string' &&
    typeof offline.fingerprint === 'string'
      ? {
          ok: true as const,
          wallMs: offline.wallMs,
          verifiedAt: offline.verifiedAt,
          fingerprint: offline.fingerprint,
        }
      : undefined
  return {
    id: value.id,
    sha: value.sha,
    packageManager: { name: manager.name, version: manager.version },
    command: value.command,
    wallMs: value.wallMs,
    installedAt: value.installedAt,
    fingerprint: value.fingerprint,
    fingerprintFiles: value.fingerprintFiles,
    ...(typeof value.diskMb === 'number' ? { diskMb: value.diskMb } : {}),
    runnerVersions,
    ...(typeof value.overlaySha256 === 'string' ? { overlaySha256: value.overlaySha256 } : {}),
    ...(offlineRecord === undefined ? {} : { offline: offlineRecord }),
  }
}
