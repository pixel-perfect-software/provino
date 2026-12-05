// T12.10's reference runs: a repository's own runner over a subject, in a fresh clone of the
// installed tree, inside the network-off sandbox. Every run of a subject clones into the same place,
// `<work>/<repo>/runs/<subject>/tree`, one run at a time, so a path derived from the tree is the same
// in every run. Each run leaves `run.json` (the `NormalizedRun`), `meta.json` (times, counts, the
// sidecar check) and the runner's raw output under `<work>/<repo>/runs/<subject>/<n>/`. The tree
// itself is deleted afterwards (`keepTree` moves it into the run's directory).
import { existsSync } from 'node:fs'
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import { parseJestCli } from '@provino/dialect-jest/internal/node'
import type { NormalizedRun, TestStatus } from '@provino/types'
import { fileHasConsole } from '../diff.ts'
import { HarnessError } from '../errors.ts'
import { isNotFound, isRecord, readIfExists } from '../internal/guards.ts'
import { createWorkDirRegistry, type WorkDirRegistry } from '../internal/work-dirs.ts'
import { countTests } from '../parse-normalized-run.ts'
import type { CommandWrap } from '../run-process.ts'
import { runSubject, type SubjectOptions, type SubjectResult } from '../run-subject.ts'
import { parseSidecar } from '../sidecar.ts'
import { corepackCommand } from './corepack.ts'
import { type CorpusDeps, defaultDeps, exitText, tailOf } from './deps.ts'
import {
  type CorpusRepo,
  type CorpusSubject,
  DEFAULT_SUBJECT_TIMEOUT_MS,
  type PrepareStep,
} from './manifest.ts'
import {
  candidateRunDir,
  harnessPackageDir,
  homeDir,
  type RepoPaths,
  repoPaths,
  runDir,
  type SubjectTree,
  subjectTree,
} from './paths.ts'
import { type IsolationHost, isolationWrap, sandboxEnv, systemTmpRoot } from './sandbox.ts'

/** The most one `prepare` step may take. */
const PREPARE_TIMEOUT_MS = 20 * 60_000

/**
 * The sidecar check (A3): every file the sidecar saw console output for has console entries in
 * the converted run.
 * @public
 */
export interface SidecarCheck {
  /** Files with at least one sidecar entry. */
  readonly files: number
  /** Of those, files whose converted run has console entries (on the file or a test). */
  readonly withConsole: number
  /** The files that have sidecar entries and no console in the run. */
  readonly missing: readonly string[]
}

/**
 * What one reference run recorded, in `meta.json`.
 * @public
 */
export interface RunMeta {
  readonly repo: string
  readonly subject: string
  readonly n: number
  readonly startedAt: string
  readonly runner: string
  readonly runnerVersion: string
  /** `local`: milliseconds. */
  readonly cloneMs: number
  readonly prepareMs: number
  readonly runMs: number
  readonly exitCode: number | null
  readonly tests: number
  readonly files: number
  readonly statuses: Readonly<Partial<Record<TestStatus, number>>>
  /** The normalization rules that changed any text in this run. */
  readonly fired: readonly string[]
  readonly sidecar: SidecarCheck
}

/**
 * How `runReference` finds its pieces, which tests replace.
 * @public
 */
export interface RunReferenceOptions {
  readonly workRoot: string
  readonly deps?: CorpusDeps
  /** Default: the real `runSubject`. */
  readonly runSubject?: (options: SubjectOptions) => Promise<SubjectResult>
  /** Run without Seatbelt (tests only; the commands never set it). */
  readonly unsandboxed?: boolean
  /** What isolates the run: the platform and environment to judge (tests only). Default: this host's. */
  readonly isolation?: IsolationHost
  /**
   * Run this checkout's `provino` bin (`provino jest`) over the subject instead of its own
   * runner (the R6 read): in `provino-<n>`, beside the reference runs, with the subject's `argv`
   * less `provinoRefuses`. `from` is where the bin is resolved from; default: this package.
   */
  readonly candidate?: { readonly from?: string }
  /** The command-line parser that says what `provino jest` refuses (tests only). Default: the Jest dialect's. */
  readonly parseCli?: typeof parseJestCli
  /**
   * Keep the clone after the run (for looking at what a test left behind): it is moved, with the
   * cache beside it, from the subject's fixed tree location into the run's directory.
   */
  readonly keepTree?: boolean
  readonly now?: () => Date
  /** Where a run's short temp directory is made (tests only). Default: the system temp root, `/private/tmp` on macOS. */
  readonly tmpRoot?: string
  /** Removes a run's short temp directory on process exit if the run never got to (tests only). */
  readonly tmpDirs?: WorkDirRegistry
  /** Removes a run's tree lock on process exit if the run never got to (tests only). */
  readonly treeLocks?: WorkDirRegistry
  /** Whether the process that holds a tree lock is still running (tests only). Default: a signal-0 check. */
  readonly alive?: (pid: number) => boolean
}

/** The short temp directories of live runs, removed on exit (a signal skips every `finally`). */
const runTmpDirs: WorkDirRegistry = createWorkDirRegistry()

/** The tree locks this process holds, removed on exit (a signal skips every `finally`). */
const runTreeLocks: WorkDirRegistry = createWorkDirRegistry()

/** Whether a process is running: signal 0 checks without sending. `EPERM` is someone else's live process. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return isRecord(error) && error.code === 'EPERM'
  }
}

/** The pid a lock file names, or `undefined` when it names none (or is gone). */
async function lockHolder(lock: string): Promise<number | undefined> {
  const text = await readIfExists(lock)
  const pid = Number.parseInt(text ?? '', 10)
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined
}

/**
 * Takes a subject's fixed tree location for one run: the lock file is linked into place from a
 * file that already holds this pid, so it never exists half-written and a second claim fails with
 * `EEXIST`. A lock whose process is gone (a run a signal ended before its exit hook) is taken
 * over; one held by a live process, this one included, refuses the run.
 */
async function claimTree(
  where: SubjectTree,
  subjectId: string,
  alive: (pid: number) => boolean,
): Promise<void> {
  await mkdir(path.dirname(where.lock), { recursive: true })
  const pending = `${where.lock}.${process.pid}.${Math.random().toString(36).slice(2)}`
  await writeFile(pending, `${process.pid}\n`)
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        await link(pending, where.lock)
        return
      } catch (error) {
        if (!isRecord(error) || error.code !== 'EEXIST') throw error
      }
      const holder = await lockHolder(where.lock)
      if (attempt > 0 || (holder !== undefined && alive(holder))) {
        throw new HarnessError(
          'HARNESS_CORPUS_RUN_FAILED',
          `${subjectId}: another run holds the subject's tree (${where.tree}; lock ${where.lock}${holder === undefined ? '' : `, pid ${holder}`}). Every run of a subject uses that one tree, so runs of a subject go one at a time: wait for the other run, or remove the lock if no run is going.`,
        )
      }
      await rm(where.lock, { force: true })
    }
  } finally {
    await rm(pending, { force: true })
  }
}

/**
 * A short temp directory for one run, by its real path. A run's own directory sits deep under the
 * work root, and a unix socket's path may not pass 104 bytes on macOS (`sun_path`), so a test that
 * listens on `<os.tmpdir()>/…/x.sock` fails with `EINVAL` when `TMPDIR` is inside it.
 */
async function makeRunTmp(root: string): Promise<string> {
  await mkdir(root, { recursive: true })
  return realpath(await mkdtemp(path.join(await realpath(root), 'pvc-')))
}

/**
 * The corepack settings of a prepare step that runs the repository's package manager: the
 * manager the install downloaded (`corepack` in the cache beside the tree, `cache`), never another one (`STRICT` off), and no download, prompt or `packageManager` rewrite.
 * With the network off corepack has nothing to fetch, and it fails on a missing version instead.
 */
function corepackEnv(cache: string): Record<string, string> {
  return {
    COREPACK_HOME: path.join(cache, 'corepack'),
    COREPACK_ENABLE_STRICT: '0',
    COREPACK_ENABLE_NETWORK: '0',
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    COREPACK_ENABLE_AUTO_PIN: '0',
  }
}

/**
 * pnpm's pre-run dependency check (its default `verify-deps-before-run: install`) decides a cloned
 * tree is out of sync and spawns `pnpm install`, which cannot work offline: the harness already
 * installed the tree with the repository's frozen install and holds it to a fingerprint, so a run
 * never lets the manager reinstall. pnpm reads this variable over the setting (and sets it itself for
 * some child processes). Yarn and npm run no install before `run`, so they get nothing.
 */
const NO_PNPM_DEPS_CHECK: Record<string, string> = { pnpm_config_verify_deps_before_run: 'false' }

/** Single-quotes a string for a POSIX shell. */
function shQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/**
 * The text of the shim that stands for the repository's package manager: `exec` of the resolved
 * corepack with `<name>@<version>` and the caller's arguments. A script such as
 * `pnpm run --filter … build` calls the manager by name, and the run's `PATH` has none.
 */
export function managerShim(invocation: {
  readonly command: string
  readonly args: readonly string[]
}): string {
  const words = [invocation.command, ...invocation.args].map(shQuote).join(' ')
  return `#!/bin/sh\nexec ${words} "$@"\n`
}

/** The system Python, which macOS ships; `clonefile(2)` has no `cp` flag that gives its one-call form. */
const PYTHON = '/usr/bin/python3'

/**
 * `clonefile(src, dst, 0)` through ctypes: one system call clones the whole tree, where `cp -cR`
 * makes one per file (which is most of a `node_modules` clone's time). Its exit status is the
 * errno, so a failure says why (45 `ENOTSUP`: not APFS; 18 `EXDEV`: another volume; 17 `EEXIST`).
 */
const CLONEFILE_PROGRAM =
  'import ctypes,sys; l=ctypes.CDLL(None,use_errno=True); r=l.clonefile(sys.argv[1].encode(),sys.argv[2].encode(),0); sys.exit(0 if r==0 else ctypes.get_errno() or 1)'

/**
 * How a tree was copied: `clonefile` (one call, copy-on-write), `cp-c` (a clone per file) or
 * `copy` (every byte: 10 to 50 times slower, on a file system that cannot clone).
 * @public
 */
export type CloneMethod = 'clonefile' | 'cp-c' | 'copy'

/**
 * Runs a command that may not even start (no `python3`): not starting is a failure like any other.
 * @returns the result, or `undefined` when the command could not be started
 */
async function attempt(
  deps: CorpusDeps,
  command: string,
  args: readonly string[],
  options: Parameters<CorpusDeps['run']>[2],
) {
  try {
    const result = await deps.run(command, args, options)
    return result.exitCode === 0 ? { ok: true as const } : { ok: false as const, result }
  } catch {
    return { ok: false as const, result: undefined }
  }
}

/**
 * Copies `src` to `dest` as cheaply as the file system allows: a single `clonefile(2)` of the
 * whole tree through `python3`, else `cp -cR`, else a plain `cp -R`. Says which one worked, and
 * for a plain copy why the clone did not (`why`).
 * @public
 */
export async function cloneTree(
  src: string,
  dest: string,
  deps: CorpusDeps = defaultDeps,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ readonly method: CloneMethod; readonly why?: string }> {
  await mkdir(path.dirname(dest), { recursive: true })
  const options = { cwd: path.dirname(dest), env, timeoutMs: 20 * 60_000 }
  const whole = await attempt(deps, PYTHON, ['-c', CLONEFILE_PROGRAM, src, dest], options)
  if (whole.ok) return { method: 'clonefile' }
  // A failed clone leaves nothing, but the next attempt must find no `dest` either way.
  await rm(dest, { recursive: true, force: true })
  const cloned = await attempt(deps, 'cp', ['-cR', src, dest], options)
  if (cloned.ok) return { method: 'cp-c' }
  await rm(dest, { recursive: true, force: true })
  const copied = await deps.run('cp', ['-R', src, dest], options)
  if (copied.exitCode !== 0) {
    throw new HarnessError(
      'HARNESS_CORPUS_RUN_FAILED',
      `could not copy ${src} to ${dest}: ${tailOf(copied, 300)}`,
    )
  }
  return {
    method: 'copy',
    why:
      cloned.result === undefined
        ? 'cp could not be started'
        : `cp -cR ${exitText(cloned.result)}: ${tailOf(cloned.result, 200)}`,
  }
}

/**
 * Whether a tree under `workRoot` can be cloned, tested once with a small tree: `undefined` when
 * it can, else the reason it cannot (`cloneTree` then copies every byte, for every run).
 * @public
 */
export async function cloneUnsupportedReason(
  workRoot: string,
  deps: CorpusDeps = defaultDeps,
): Promise<string | undefined> {
  const probe = path.join(workRoot, '_clone-probe')
  await rm(probe, { recursive: true, force: true })
  await mkdir(path.join(probe, 'src'), { recursive: true })
  await writeFile(path.join(probe, 'src', 'file'), 'x')
  try {
    const { method, why } = await cloneTree(path.join(probe, 'src'), path.join(probe, 'dest'), deps)
    return method === 'copy' ? (why ?? 'unknown') : undefined
  } finally {
    await rm(probe, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** `command` as the clone finds it: a tool in a `node_modules/.bin` of the subject or the root, else by name. */
export function resolvePrepareCommand(
  step: PrepareStep,
  tree: string,
  exists: (file: string) => boolean,
): string {
  if (step.command === 'node') return process.execPath
  const cwd = path.join(tree, step.cwd ?? '.')
  for (const dir of [
    path.join(cwd, 'node_modules', '.bin'),
    path.join(tree, 'node_modules', '.bin'),
  ]) {
    const candidate = path.join(dir, step.command)
    if (exists(candidate)) return candidate
  }
  return step.command
}

/**
 * The files of an install listing (`install.files.txt`) that are links whose text resolves into
 * `cache`: what a global virtual store writes. `src` is the tree the listing's paths are
 * relative to.
 */
export function linksIntoCache(listing: string, src: string, cache: string): string[] {
  const found: string[] = []
  for (const line of listing.split('\n')) {
    if (!line.startsWith('l\t')) continue
    const [, file = '', ...rest] = line.split('\t')
    const target = rest.join('\t')
    if (path.isAbsolute(target)) continue
    const resolved = path.resolve(src, path.dirname(file), target)
    if (resolved === cache || resolved.startsWith(`${cache}${path.sep}`)) found.push(file)
  }
  return found
}

/**
 * Makes the repository's cache reachable from a run's clone at the place the install saw it. A
 * package manager with a global virtual store (pnpm's) writes `node_modules` entries as relative
 * links into `<work>/<id>/cache`, which is the parent of `src`; a clone's parent is the subject's
 * runs directory, so without `cache` there (`at`) every such link dangles.
 *
 * What keeps a run from changing the shared cache depends on the mode. Under Seatbelt (`link`)
 * the run gets a link to the cache's real path: the profile allows writes to the run directory's
 * real path alone, and Seatbelt matches real paths, so a write through the link is refused. With no
 * Seatbelt wrap (the Linux container, `--unsandboxed`) nothing refuses a write, so the run gets
 * its own copy-on-write clone of the cache (`cloneTree`, the way the tree is cloned) at `at`; a
 * write lands in the clone and goes with it. A cache that cannot be cloned is
 * copied byte for byte, once per run.
 *
 * A cache that is gone while the install's listing has links into it fails the run, since the run
 * would otherwise fail later as a missing runner. `listing` is `install.files.txt`'s text, when it
 * exists.
 */
export async function provideCache(
  at: string,
  paths: Pick<RepoPaths, 'cache' | 'src'>,
  mode: 'link' | 'clone',
  listing: string | undefined,
  deps: CorpusDeps = defaultDeps,
): Promise<void> {
  if (!existsSync(paths.cache)) {
    const linked = listing === undefined ? [] : linksIntoCache(listing, paths.src, paths.cache)
    if (linked.length === 0) return
    throw new HarnessError(
      'HARNESS_CORPUS_RUN_FAILED',
      `the install cache is missing (${paths.cache}) and ${linked.length} links in the installed tree point into it, such as ${linked[0]}; run "corpus install <id>" again`,
    )
  }
  if (mode === 'link') await symlink(await realpath(paths.cache), at)
  else await cloneTree(await realpath(paths.cache), at, deps)
}

/**
 * Which files the sidecar saw output for, and whether the converted run has console entries for
 * each of them (A3). `rootDir` makes the sidecar's absolute paths relative, as the run's are; the
 * runners print real paths, so `extraRoots` (the realpath of a root that has a symlink in it) is
 * tried too, as the conversion does.
 * @public
 */
export function checkSidecar(
  sidecarText: string,
  run: NormalizedRun,
  rootDir: string,
  extraRoots: readonly string[] = [],
): SidecarCheck {
  const withOutput = new Set<string>()
  for (const entry of parseSidecar(sidecarText, 'sidecar')) {
    if (entry.file === undefined) continue
    withOutput.add(relativeToRoots(entry.file, [rootDir, ...extraRoots]))
  }
  const missing: string[] = []
  let withConsole = 0
  for (const file of [...withOutput].toSorted()) {
    const found = run.files.find((candidate) => candidate.file === file)
    if (found !== undefined && fileHasConsole(found)) withConsole++
    else missing.push(file)
  }
  return { files: withOutput.size, withConsole, missing }
}

/** `file` relative to the first root that holds it (the first root's spelling if none does). */
function relativeToRoots(file: string, roots: readonly string[]): string {
  const relatives = roots.map((root) => path.relative(root, file))
  const inside = relatives.find(
    (relative) => !relative.startsWith('..') && !path.isAbsolute(relative),
  )
  return (inside ?? relatives[0] ?? file).split(path.sep).join('/')
}

function statusCounts(run: NormalizedRun): Partial<Record<TestStatus, number>> {
  const counts: Partial<Record<TestStatus, number>> = {}
  for (const file of run.files) {
    for (const test of file.tests) counts[test.status] = (counts[test.status] ?? 0) + 1
  }
  return counts
}

/**
 * The subject's environment with the `NODE_PATH` pnpm's `.bin` shims would give a runner: the
 * hoist directory `node_modules/.pnpm/node_modules` of the clone, when the tree has one, after any
 * `NODE_PATH` the subject sets. A package a preset requires without declaring it (a React Native
 * preset's `require.resolve('react-native')`) is found there when the install's real paths sit in a
 * global virtual store, whose siblings do not hold it. The runner's own store directories, which
 * the shim also lists, are redundant: Node resolves a package's dependencies from its real path.
 * npm and yarn shims set nothing, so a tree without the directory gets nothing.
 */
function withPnpmNodePath(
  tree: string,
  extra: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const hoisted = path.join(tree, 'node_modules', '.pnpm', 'node_modules')
  if (!existsSync(hoisted)) return extra
  const own = extra.NODE_PATH
  return {
    ...extra,
    NODE_PATH: own === undefined || own === '' ? hoisted : [own, hoisted].join(path.delimiter),
  }
}

/** The flags `provino jest` refuses on `argv`, and its positionals, as the parser reads them. */
function parsedRefusals(
  argv: readonly string[],
  parse: typeof parseJestCli,
): { refused: Set<string>; positionals: string } | undefined {
  try {
    const parsed = parse(argv)
    const refused = new Set<string>()
    for (const diagnostic of parsed.diagnostics) {
      if (
        diagnostic.level === 'error' &&
        diagnostic.code === 'JEST_CLI_UNSUPPORTED' &&
        diagnostic.key !== undefined
      )
        refused.add(diagnostic.key)
    }
    return { refused, positionals: JSON.stringify(parsed.argv._) }
  } catch {
    return undefined
  }
}

/**
 * `provino jest`'s arguments for a subject: its `argv` without the options the manifest says
 * `provino jest` refuses. What to drop comes from the dialect's own parser, the one that checks
 * `provinoRefuses`: for each token, the shortest run of tokens whose removal makes the parser stop
 * reporting a refused option and leaves its positionals (the test path patterns) as they were. So
 * an alias (`-u`), the kebab-case spelling, `--flag=value` and `--flag value` all go, with the
 * value token, and a test path pattern beside them stays.
 * @public
 */
export function candidateArgv(
  subject: Pick<CorpusSubject, 'argv' | 'provinoRefuses'>,
  parse: typeof parseJestCli = parseJestCli,
): string[] {
  const refusedNames = new Set((subject.provinoRefuses ?? []).map((entry) => entry.flag))
  let argv = [...subject.argv]
  if (refusedNames.size === 0) return argv
  for (;;) {
    const before = parsedRefusals(argv, parse)
    if (before === undefined) return argv
    const targets = [...before.refused].filter((flag) => refusedNames.has(flag))
    if (targets.length === 0) return argv
    let dropped = false
    scan: for (let length = 1; length <= argv.length; length++) {
      for (let index = 0; index + length <= argv.length; index++) {
        const rest = [...argv.slice(0, index), ...argv.slice(index + length)]
        const after = parsedRefusals(rest, parse)
        if (
          after !== undefined &&
          after.positionals === before.positionals &&
          targets.some((flag) => !after.refused.has(flag))
        ) {
          argv = rest
          dropped = true
          break scan
        }
      }
    }
    if (!dropped) return argv
  }
}

/**
 * One reference run: a fresh clone of the installed tree at the subject's fixed tree location
 * (`subjectTree`, emptied first and held by a lock for the run), `prepare` steps, then the subject
 * through `runSubject`, both inside the sandbox. A `HARNESS_*` error from the conversion fails the
 * run. The run's directory is replaced, so a re-run starts clean.
 * @public
 */
export async function runReference(
  repo: CorpusRepo,
  subject: CorpusSubject,
  n: number,
  options: RunReferenceOptions,
): Promise<RunMeta> {
  const deps = options.deps ?? defaultDeps
  const run = options.runSubject ?? runSubject
  const paths = repoPaths(options.workRoot, repo)
  const candidate = options.candidate
  if (candidate !== undefined && subject.runner !== 'jest') {
    throw new HarnessError(
      'HARNESS_CORPUS_RUN_FAILED',
      `${subject.id} is a ${subject.runner} subject: \`provino jest\` runs Jest projects only`,
    )
  }
  const dir =
    candidate === undefined ? runDir(paths, subject.id, n) : candidateRunDir(paths, subject.id, n)
  const where = subjectTree(paths, subject.id)
  const { tree } = where
  const treeLocks = options.treeLocks ?? runTreeLocks
  await claimTree(where, subject.id, options.alive ?? processAlive)
  treeLocks.track(where.lock)
  const startedAt = (options.now ?? (() => new Date()))()
  const tmpDirs = options.tmpDirs ?? runTmpDirs
  let tmp: string | undefined

  try {
    await rm(dir, { recursive: true, force: true })
    await mkdir(homeDir(dir), { recursive: true })
    // Whatever an earlier run left in the fixed location (a signal ends a run before its cleanup).
    await rm(tree, { recursive: true, force: true })
    await rm(where.cache, { recursive: true, force: true })
    tmp = await makeRunTmp(options.tmpRoot ?? systemTmpRoot())
    tmpDirs.track(tmp)
    const cloneStart = performance.now()
    const wrap: CommandWrap | undefined =
      options.unsandboxed === true
        ? undefined
        : await isolationWrap({
            runDir: dir,
            workRoot: options.workRoot,
            tmp,
            tree,
            ...options.isolation,
          })
    await cloneTree(paths.src, tree, deps)
    await provideCache(
      where.cache,
      paths,
      wrap === undefined ? 'clone' : 'link',
      await readIfExists(paths.installFiles),
      deps,
    )
    const cloneMs = Math.round(performance.now() - cloneStart)

    const env = sandboxEnv({
      runDir: dir,
      tmp,
      pathPrefix: [
        path.join(tree, subject.cwd, 'node_modules', '.bin'),
        path.join(tree, 'node_modules', '.bin'),
      ],
      extra: withPnpmNodePath(tree, subject.env),
    })

    const prepareStart = performance.now()
    // The repository's own package manager is not on the run's PATH. A prepare step that names it
    // runs a shim in `<run>/bin` that execs the pinned version through corepack, and that directory
    // leads `PATH` for every prepare step, so a script that calls the manager by name gets the same
    // pinned, offline one. The subject's runner does not see the shim.
    const steps = subject.prepare ?? []
    let prepareEnv = env
    let shim: string | undefined
    if (steps.some((step) => step.command === repo.install.name)) {
      const binDir = path.join(dir, 'bin')
      shim = path.join(binDir, repo.install.name)
      await mkdir(binDir, { recursive: true })
      await writeFile(
        shim,
        managerShim(
          corepackCommand(await deps.resolveCorepack(), [
            `${repo.install.name}@${repo.install.version}`,
          ]),
        ),
      )
      await chmod(shim, 0o755)
      prepareEnv = {
        ...env,
        ...corepackEnv(where.cache),
        ...(repo.install.name === 'pnpm' ? NO_PNPM_DEPS_CHECK : {}),
        PATH: [binDir, env.PATH].filter((part) => part !== undefined).join(path.delimiter),
      }
    }
    for (const step of steps) {
      const invocation =
        shim !== undefined && step.command === repo.install.name
          ? { command: shim, args: step.args }
          : { command: resolvePrepareCommand(step, tree, existsSync), args: step.args }
      const target = wrap === undefined ? invocation : wrap(invocation.command, invocation.args)
      const result = await deps.run(target.command, target.args, {
        cwd: path.join(tree, step.cwd ?? '.'),
        env: prepareEnv,
        timeoutMs: PREPARE_TIMEOUT_MS,
        tailChars: 3_000,
      })
      if (result.exitCode !== 0 || result.timedOut) {
        throw new HarnessError(
          'HARNESS_CORPUS_RUN_FAILED',
          `${subject.id} run ${n}: prepare "${step.command} ${step.args.join(' ')}" ${exitText(result)}:\n${tailOf(result, 1500)}`,
        )
      }
    }
    const prepareMs = Math.round(performance.now() - prepareStart)

    const real = await realpath(tree)
    // The runners print real paths, so a root with a symlink in it is known by both names.
    const extraRoots = real === tree ? [] : [real]
    const fired = new Set<string>()
    const outDir = path.join(dir, 'out')
    const result = await run({
      runner: candidate === undefined ? subject.runner : 'provino-jest',
      cwd: path.join(tree, subject.cwd),
      rootDir: tree,
      extraRoots,
      argv: candidate === undefined ? subject.argv : candidateArgv(subject, options.parseCli),
      ...(candidate === undefined ? {} : { from: candidate.from ?? harnessPackageDir() }),
      env,
      suite: subject.id,
      outDir,
      timeoutMs: subject.timeoutMs ?? DEFAULT_SUBJECT_TIMEOUT_MS,
      fired,
      ...(wrap === undefined ? {} : { wrap }),
    })

    // A candidate run keeps console through the same sidecar reporter, so the same check reads it.
    if (candidate !== undefined && result.sidecar === undefined) {
      throw new HarnessError(
        'HARNESS_SIDECAR_MISSING',
        `${subject.id}: the candidate run returned no sidecar, so its console cannot be checked`,
      )
    }
    const sidecar = checkSidecar(result.sidecar ?? '', result.run, tree, extraRoots)
    const meta: RunMeta = {
      repo: repo.id,
      subject: subject.id,
      n,
      startedAt: startedAt.toISOString(),
      runner: candidate === undefined ? subject.runner : 'provino',
      runnerVersion: result.runnerVersion,
      cloneMs,
      prepareMs,
      runMs: Math.round(result.process.wallMs),
      exitCode: result.exitCode,
      tests: countTests(result.run),
      files: result.run.files.length,
      statuses: statusCounts(result.run),
      fired: [...fired].toSorted(),
      sidecar,
    }
    await writeFile(path.join(dir, 'run.json'), `${JSON.stringify(result.run)}\n`)
    await writeFile(path.join(dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`)
    return meta
  } finally {
    // A failed run leaves no clone (with its node_modules) behind either, and `keepTree` moves it
    // with its cache into the run's directory, where the tree's relative links into `../cache`
    // still resolve; the fixed location is empty for the next run. A failed cleanup must not
    // replace the run's own error.
    for (const [from, kept] of [
      [tree, 'tree'],
      [where.cache, 'cache'],
    ] as const) {
      const done =
        options.keepTree === true
          ? rename(from, path.join(dir, kept)).catch((error: unknown) =>
              isNotFound(error) ? undefined : rm(from, { recursive: true, force: true }),
            )
          : rm(from, { recursive: true, force: true })
      await done.catch(() => undefined)
    }
    await rm(where.lock, { force: true }).catch(() => undefined)
    treeLocks.forget(where.lock)
    if (tmp !== undefined) {
      await rm(tmp, { recursive: true, force: true }).catch(() => undefined)
      tmpDirs.forget(tmp)
    }
  }
}

/**
 * Reads a finished run's `meta.json`, or `undefined` when the run is not there or not finished.
 * @public
 */
export async function readRunMeta(
  paths: RepoPaths,
  subjectId: string,
  n: number,
  kind: RunKind = 'reference',
): Promise<RunMeta | undefined> {
  const text = await readIfExists(path.join(dirOf(paths, subjectId, n, kind), 'meta.json'))
  if (text === undefined) return undefined
  const value: unknown = JSON.parse(text)
  return isRecord(value) && typeof value.subject === 'string' ? asRunMeta(value) : undefined
}

function asRunMeta(value: Record<string, unknown>): RunMeta | undefined {
  const sidecar = value.sidecar
  if (
    typeof value.repo !== 'string' ||
    typeof value.subject !== 'string' ||
    typeof value.n !== 'number' ||
    typeof value.startedAt !== 'string' ||
    typeof value.runner !== 'string' ||
    typeof value.runnerVersion !== 'string' ||
    typeof value.cloneMs !== 'number' ||
    typeof value.prepareMs !== 'number' ||
    typeof value.runMs !== 'number' ||
    typeof value.tests !== 'number' ||
    typeof value.files !== 'number' ||
    !isRecord(value.statuses) ||
    !Array.isArray(value.fired) ||
    !isRecord(sidecar) ||
    typeof sidecar.files !== 'number' ||
    typeof sidecar.withConsole !== 'number' ||
    !Array.isArray(sidecar.missing)
  ) {
    return undefined
  }
  const statuses: Partial<Record<TestStatus, number>> = {}
  for (const [key, count] of Object.entries(value.statuses)) {
    if (typeof count !== 'number') return undefined
    const status = STATUSES.find((candidate) => candidate === key)
    if (status === undefined) return undefined
    statuses[status] = count
  }
  return {
    repo: value.repo,
    subject: value.subject,
    n: value.n,
    startedAt: value.startedAt,
    runner: value.runner,
    runnerVersion: value.runnerVersion,
    cloneMs: value.cloneMs,
    prepareMs: value.prepareMs,
    runMs: value.runMs,
    exitCode: typeof value.exitCode === 'number' ? value.exitCode : null,
    tests: value.tests,
    files: value.files,
    statuses,
    fired: value.fired.filter((id): id is string => typeof id === 'string'),
    sidecar: {
      files: sidecar.files,
      withConsole: sidecar.withConsole,
      missing: sidecar.missing.filter((file): file is string => typeof file === 'string'),
    },
  }
}

const STATUSES: readonly TestStatus[] = ['passed', 'failed', 'skipped', 'todo', 'notRun']

/**
 * Whose run a number names: the subject's own runner's (`reference`) or Provino's (`provino`).
 * @public
 */
export type RunKind = 'reference' | 'provino'

function dirOf(paths: RepoPaths, subjectId: string, n: number, kind: RunKind): string {
  return kind === 'reference' ? runDir(paths, subjectId, n) : candidateRunDir(paths, subjectId, n)
}

/**
 * One finished run's `NormalizedRun` file.
 * @public
 */
export function runFile(
  paths: RepoPaths,
  subjectId: string,
  n: number,
  kind: RunKind = 'reference',
): string {
  return path.join(dirOf(paths, subjectId, n, kind), 'run.json')
}

/**
 * Whether a run is already on disk (its `meta.json` is written last).
 * @public
 */
export async function hasRun(
  paths: RepoPaths,
  subjectId: string,
  n: number,
  kind: RunKind = 'reference',
): Promise<boolean> {
  return existsSync(path.join(dirOf(paths, subjectId, n, kind), 'meta.json'))
}

/**
 * The numbers of the finished runs of a subject, ascending.
 * @public
 */
export async function listRuns(paths: RepoPaths, subjectId: string): Promise<number[]> {
  let names: string[]
  try {
    names = await readdir(path.join(paths.runs, subjectId))
  } catch (cause) {
    if (isNotFound(cause)) return []
    throw cause
  }
  const numbers = names.filter((name) => /^[1-9]\d*$/.test(name)).map(Number)
  const finished: number[] = []
  for (const n of numbers.toSorted((a, b) => a - b)) {
    if (await hasRun(paths, subjectId, n)) finished.push(n)
  }
  return finished
}
