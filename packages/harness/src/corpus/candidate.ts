// The R6 read's Provino (D272): packed from this checkout's built packages and installed once per
// `corpus run --candidate` command, in the parent process, so the sandboxed candidate runs start a
// user's install. Provino's own frames then sit under `node_modules`, where a project's stack
// filter that drops only `node_modules` frames leaves them out, as it does for any installed runner.
import { createHash } from 'node:crypto'
import { type Dirent, existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import { HarnessError } from '../errors.ts'
import { isRecord } from '../internal/guards.ts'
import { resolveRunnerPackage } from '../runner-package.ts'
import { type CorpusDeps, exitText, tailOf } from './deps.ts'
import { repoRoot } from './paths.ts'

/**
 * The packages the read installs, as `pnpm smoke:install`'s Jest case does: `provino` (it inlines
 * every engine package) and the Jest dialect's add-on, which reaches the engine through its
 * `provino` peer. No other tarball is installed, so no registry copy of Provino is ever fetched.
 * @internal
 */
export const CANDIDATE_PACKAGES: readonly string[] = ['provino', '@provino/dialect-jest']

/** The directory under the work root that holds the installs, one per set of tarballs. */
const INSTALLS_DIR = '_provino'

/** The file an install writes last: a directory without it is half-made and is made again. */
const DONE_FILE = '.installed'

/** Packing every package and installing two is minutes at most; a hang ends here. */
const STEP_TIMEOUT_MS = 600_000

/**
 * A packed, installed Provino ready for the read.
 * @internal
 */
export interface CandidateInstall {
  /** The install's directory: `provino` resolves from it, under its `node_modules`. */
  readonly dir: string
  /** `provino`'s version, as packed. */
  readonly version: string
  /** True when an earlier command installed the same tarballs and this one reused them. */
  readonly reused: boolean
}

/**
 * What `prepareCandidate` needs.
 * @internal
 */
export interface PrepareCandidateOptions {
  readonly workRoot: string
  readonly deps: CorpusDeps
  /** The checkout whose packages are packed. Default: this one. */
  readonly root?: string
  /** The environment of the pack and the install. Default: this process's. */
  readonly env?: NodeJS.ProcessEnv
}

/** A workspace package under `packages/`: its directory and manifest. */
interface WorkspacePackage {
  readonly dir: string
  readonly name: string
  readonly version: string
  readonly published: boolean
  readonly built: boolean
}

function failed(message: string): HarnessError {
  return new HarnessError('HARNESS_CORPUS_RUN_FAILED', message)
}

async function workspacePackages(root: string): Promise<WorkspacePackage[]> {
  const found: WorkspacePackage[] = []
  const base = path.join(root, 'packages')
  for (const entry of await readdir(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = path.join(base, entry.name)
    let manifest: unknown
    try {
      manifest = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'))
    } catch {
      continue // A directory with no package.json is no package.
    }
    if (!isRecord(manifest) || typeof manifest.name !== 'string') continue
    const scripts = isRecord(manifest.scripts) ? manifest.scripts : {}
    found.push({
      dir,
      name: manifest.name,
      version: typeof manifest.version === 'string' ? manifest.version : '',
      published: manifest.private !== true,
      built: typeof scripts.build === 'string',
    })
  }
  return found.sort((a, b) => a.dir.localeCompare(b.dir))
}

/** The newest modification time of the files under `dir` that `include` takes, with that file. */
async function newest(
  dir: string,
  include: (file: string) => boolean,
): Promise<{ readonly ms: number; readonly file: string } | undefined> {
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { recursive: true, withFileTypes: true })
  } catch {
    return undefined
  }
  let best: { ms: number; file: string } | undefined
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath, entry.name)
    if (!include(file)) continue
    const { mtimeMs } = await stat(file)
    if (best === undefined || mtimeMs > best.ms) best = { ms: mtimeMs, file }
  }
  return best
}

/** The build's inputs leave tests out (`turbo.json`), so editing one leaves `dist` as it was. */
function isBuildInput(file: string): boolean {
  return !/\.test(?:-d)?\.ts$/.test(file)
}

/**
 * Every published package with a build must have a `dist` no older than its `src`: `provino`
 * inlines the engine packages, so a stale one would run old code under the new code's name.
 * @internal
 */
export async function staleBuilds(root: string): Promise<string[]> {
  const problems: string[] = []
  for (const pkg of await workspacePackages(root)) {
    if (!pkg.published || !pkg.built) continue
    const dist = await newest(path.join(pkg.dir, 'dist'), () => true)
    if (dist === undefined) {
      problems.push(`${pkg.name} has no dist`)
      continue
    }
    const src = await newest(path.join(pkg.dir, 'src'), isBuildInput)
    if (src !== undefined && src.ms > dist.ms) {
      problems.push(`${pkg.name}'s dist is older than ${path.relative(root, src.file)}`)
    }
  }
  return problems
}

/** `pnpm pack`'s file name for a package: `@scope/name` becomes `scope-name-<version>.tgz`. */
function tarballName(name: string, version: string): string {
  return `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`
}

async function sha256(file: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(file))
    .digest('hex')
}

/** pnpm as the running `pnpm` script named it, else the one on `PATH` (as the install smoke does). */
function pnpmCommand(env: NodeJS.ProcessEnv): { command: string; prefix: string[] } {
  const execPath = env.npm_execpath
  if (execPath?.includes('pnpm') === true && /\.[cm]?js$/.test(execPath)) {
    return { command: process.execPath, prefix: [execPath] }
  }
  return { command: 'pnpm', prefix: [] }
}

/**
 * Packs this checkout's built packages (`pnpm pack:all`'s packer, without its build) and installs
 * `CANDIDATE_PACKAGES` from their tarballs into `<work>/_provino/<key>/` with pnpm, outside any
 * workspace, as `pnpm smoke:install` installs them; `key` is a hash of the tarballs, so a repeat
 * read of the same build reuses the install. Refuses, before it packs, a build that is missing or
 * older than its sources: run `pnpm build` first. The install needs the registry (or pnpm's store)
 * for Provino's third-party dependencies, so it runs here, outside the sandbox.
 * @internal
 */
export async function prepareCandidate(
  options: PrepareCandidateOptions,
): Promise<CandidateInstall> {
  const root = options.root ?? repoRoot()
  const env = options.env ?? process.env
  const stale = await staleBuilds(root)
  if (stale.length > 0) {
    throw failed(
      `the R6 read runs Provino packed from this checkout's build, which is missing or stale (${stale.join('; ')}): run pnpm build first (pnpm build --force if the sources were only touched)`,
    )
  }
  const packages = await workspacePackages(root)
  const wanted = CANDIDATE_PACKAGES.map((name) => {
    const pkg = packages.find((candidate) => candidate.name === name)
    if (pkg === undefined) throw failed(`${root} has no package ${name} to pack`)
    return pkg
  })

  const installs = path.join(options.workRoot, INSTALLS_DIR)
  await mkdir(installs, { recursive: true })
  const packDir = await mkdtemp(path.join(installs, 'pack-'))
  try {
    const packed = await options.deps.run(
      process.execPath,
      [path.join(root, 'tooling', 'packaging', 'src', 'cli.ts'), 'pack', '--out', packDir],
      { cwd: root, env, timeoutMs: STEP_TIMEOUT_MS, tailChars: 3_000 },
    )
    if (packed.exitCode !== 0 || packed.timedOut) {
      throw failed(`packing this checkout's packages ${exitText(packed)}:\n${tailOf(packed, 1500)}`)
    }
    const tarballs: { readonly name: string; readonly file: string; readonly sha: string }[] = []
    for (const pkg of wanted) {
      const file = path.join(packDir, tarballName(pkg.name, pkg.version))
      if (!existsSync(file)) throw failed(`packing wrote no ${path.basename(file)} for ${pkg.name}`)
      tarballs.push({ name: pkg.name, file, sha: await sha256(file) })
    }
    const key = createHash('sha256')
      .update(tarballs.map((tarball) => `${tarball.name}\0${tarball.sha}\n`).join(''))
      .digest('hex')
      .slice(0, 16)
    const dir = path.join(installs, key)
    const version = wanted[0]?.version ?? ''
    if (existsSync(path.join(dir, DONE_FILE))) {
      await checkInstall(dir)
      return { dir, version, reused: true }
    }

    // A half-made install (a signal, a failed pnpm) is made again from nothing.
    await rm(dir, { recursive: true, force: true })
    await mkdir(path.join(dir, 'tarballs'), { recursive: true })
    const dependencies: Record<string, string> = {}
    for (const tarball of tarballs) {
      const target = path.join(dir, 'tarballs', path.basename(tarball.file))
      await rename(tarball.file, target)
      dependencies[tarball.name] = `file:./tarballs/${path.basename(target)}`
    }
    await writeFile(
      path.join(dir, 'package.json'),
      `${JSON.stringify({ name: 'provino-r6-read', private: true, dependencies }, null, 2)}\n`,
    )
    const { command, prefix } = pnpmCommand(env)
    const installed = await options.deps.run(
      command,
      [...prefix, 'install', '--ignore-workspace', '--prefer-offline'],
      { cwd: dir, env, timeoutMs: STEP_TIMEOUT_MS, tailChars: 3_000 },
    )
    if (installed.exitCode !== 0 || installed.timedOut) {
      throw failed(
        `installing the packed Provino in ${dir} ${exitText(installed)}:\n${tailOf(installed, 1500)}`,
      )
    }
    await checkInstall(dir)
    await writeFile(
      path.join(dir, DONE_FILE),
      `${tarballs.map((t) => `${t.sha}  ${path.basename(t.file)}`).join('\n')}\n`,
    )
    return { dir, version, reused: false }
  } finally {
    await rm(packDir, { recursive: true, force: true })
  }
}

/**
 * The install's `provino` resolves from `dir` to a built bin whose real path has a
 * `node_modules` segment, which is what the read is for.
 */
async function checkInstall(dir: string): Promise<void> {
  const bin = await realpath(resolveRunnerPackage('provino', dir).bin)
  if (!bin.split(path.sep).includes('node_modules')) {
    throw failed(`the installed provino's bin ${bin} is not under node_modules`)
  }
}
