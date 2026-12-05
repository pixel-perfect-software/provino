// T12.9's installer with a fake package manager: the plan for each manager, the environment, the
// tree fingerprint, `installRepo` and the offline re-install. No network, no real install.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'provino'
import { HarnessError } from '../errors.ts'
import { compareStrings } from '../internal/guards.ts'
import { defaultDeps } from './deps.ts'
import { digestFile, indexTarball, rememberedEntries, sha256OfFile } from './fetch.ts'
import {
  describeFingerprintDiff,
  findNodeModules,
  fingerprintListing,
  fingerprintTree,
  installEnv,
  installPlan,
  installRepo,
  lockRepo,
  readInstallRecord,
  readRepoRc,
  reinstallOffline,
} from './install.ts'
import type { CorpusRepo } from './manifest.ts'
import { type RepoPaths, repoPaths } from './paths.ts'
import type { IsolationHost } from './sandbox.ts'
import {
  type Call,
  CONTAINER_HOST,
  FAKE_COREPACK,
  fakeDeps,
  finished,
  makeRepo,
  makeSubject,
  makeTarball,
  SEATBELT_HOST,
  tempDir,
  writeTree,
} from './test-support.ts'

/** The macOS host with its own lock root, so no test writes pnpm's lock directories into the real temp root. */
async function seatbeltHost(): Promise<IsolationHost> {
  return { ...SEATBELT_HOST, lockRoot: await tempDir('lock-root') }
}

function repoOf(name: 'npm' | 'pnpm' | 'yarn', version: string, lockfile: string) {
  return makeRepo({ install: { name, version, lockfile } })
}

const NOW = () => new Date('2026-11-12T10:00:00Z')

function hasCode(code: string) {
  return (error: unknown) => error instanceof HarnessError && error.code === code
}

/** A work directory with an "extracted" tree for the repository, as `corpus fetch` leaves one. */
async function workWithTree(repo = makeRepo(), files: Record<string, string> = {}) {
  const work = await tempDir('install')
  const paths = repoPaths(work, repo)
  await writeTree(paths.src, { 'package.json': '{}', 'package-lock.json': '{}', ...files })
  await writeFile(paths.srcMarker, `${repo.sha}\n`)
  return { work, paths }
}

/** What a fake install puts in `node_modules`: the runner at `version`. */
async function installRunner(src: string, version: string, name = 'jest'): Promise<void> {
  await writeTree(path.join(src, 'node_modules', name), {
    'package.json': JSON.stringify({ name, version, bin: { [name]: 'bin.js' } }),
    'bin.js': '',
  })
}

test('the online install environment is an allowlist inside the work directory, scripts off', () => {
  const paths = repoPaths('/work', makeRepo())
  const env = installEnv({
    paths,
    offline: false,
    inherited: { HTTPS_PROXY: 'http://proxy:3128', AWS_SECRET: 'x', HOME: '/Users/me' },
    nodeDir: '/node/bin',
  })
  assert.equal(env.HOME, '/work/demo/home')
  assert.equal(env.PATH, '/node/bin:/usr/bin:/bin:/usr/sbin:/sbin')
  assert.equal(env.npm_config_ignore_scripts, 'true')
  assert.equal(env.YARN_ENABLE_SCRIPTS, 'false')
  assert.equal(env.npm_config_cache, '/work/demo/cache/npm')
  assert.equal(env.HTTPS_PROXY, 'http://proxy:3128', 'the proxy passes through when online')
  assert.equal(env.NODE_USE_ENV_PROXY, '1')
  assert.equal(env.AWS_SECRET, undefined)
  assert.equal(env.npm_config_offline, undefined)
  assert.equal(
    env.COREPACK_ENABLE_STRICT,
    '0',
    'corepack runs the manager the manifest pins, not the packageManager of a package.json it finds above the repository',
  )
})

test('the offline environment has no proxy and tells each tool the network is off', () => {
  const env = installEnv({
    paths: repoPaths('/work', makeRepo()),
    offline: true,
    inherited: { HTTPS_PROXY: 'http://proxy:3128' },
  })
  assert.equal(env.HTTPS_PROXY, undefined)
  assert.equal(env.NODE_USE_ENV_PROXY, undefined)
  assert.equal(env.npm_config_offline, 'true')
  assert.equal(env.COREPACK_ENABLE_NETWORK, '0')
  assert.equal(env.COREPACK_ENABLE_STRICT, '0')
  assert.equal(env.YARN_ENABLE_NETWORK, 'false')
})

test('pnpm at a pinned version runs through corepack, frozen, scripts off, store in the work dir', async () => {
  const repo = makeRepo({
    install: { name: 'pnpm', version: '12.4.2', lockfile: 'pnpm-lock.yaml' },
  })
  const plan = installPlan(repo, { workRoot: '/work', offline: false })
  assert.equal(plan.command, 'corepack')
  assert.deepEqual(plan.args, [
    'pnpm@12.4.2',
    'install',
    '--frozen-lockfile',
    '--ignore-scripts',
    '--store-dir',
    '/work/demo/cache/pnpm-store',
  ])
  assert.equal(plan.cwd, '/work/demo/src')
  assert.deepEqual(plan.manager, { name: 'pnpm', version: '12.4.2' })
})

test('pnpm adds --offline when offline, at the manifest version and no other', async () => {
  const repo = makeRepo({
    install: { name: 'pnpm', version: '9.15.9', lockfile: 'pnpm-lock.yaml' },
  })
  const plan = installPlan(repo, { workRoot: '/work', offline: true })
  assert.deepEqual(plan.manager, { name: 'pnpm', version: '9.15.9' })
  assert.equal(plan.args[0], 'pnpm@9.15.9')
  assert.ok(plan.args.includes('--offline'))
})

test('npm goes through corepack at the manifest version, with no default of our own', async () => {
  const online = installPlan(makeRepo(), { workRoot: '/work', offline: false })
  assert.equal(online.command, 'corepack')
  assert.deepEqual(online.args, [
    'npm@11.19.1',
    'ci',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
  ])
  assert.deepEqual(online.manager, { name: 'npm', version: '11.19.1' })
  const pinned = installPlan(
    makeRepo({ install: { name: 'npm', version: '10.9.2', lockfile: 'package-lock.json' } }),
    { workRoot: '/work', offline: true },
  )
  assert.equal(pinned.command, 'corepack')
  assert.deepEqual(pinned.args.slice(0, 2), ['npm@10.9.2', 'ci'])
  assert.ok(pinned.args.includes('--offline'))
})

test('Yarn classic is frozen with scripts off, Berry is immutable', async () => {
  const classic = installPlan(
    makeRepo({ install: { name: 'yarn', version: '1.22.22', lockfile: 'yarn.lock' } }),
    { workRoot: '/work', offline: true },
  )
  assert.deepEqual(classic.args.slice(0, 5), [
    'yarn@1.22.22',
    'install',
    '--frozen-lockfile',
    '--ignore-scripts',
    '--non-interactive',
  ])
  assert.ok(classic.args.includes('--no-default-rc'), 'the walk up from the work dir is cut')
  assert.ok(classic.args.includes('--offline'))
  const berry = installPlan(
    makeRepo({ install: { name: 'yarn', version: '4.5.0', lockfile: 'yarn.lock' } }),
    { workRoot: '/work', offline: false },
  )
  assert.deepEqual(berry.args, ['yarn@4.5.0', 'install', '--immutable'])
})

test("Yarn classic gets the repository's root rc files, and no other manager does", async () => {
  // Yarn 1.22.22 getRcConfigForCwd: `--no-default-rc` skips the walk, `--use-yarnrc` still loads one file.
  const classic = repoOf('yarn', '1.22.22', 'yarn.lock')
  const rc = {
    yarnrc: '/work/demo/src/.yarnrc',
    npmrc: { 'package-lock': 'false', 'save-exact': 'true' },
  }
  const plan = installPlan(classic, { workRoot: '/work', offline: true, rc })
  assert.deepEqual(plan.rcArgs, ['--no-default-rc', '--use-yarnrc', '/work/demo/src/.yarnrc'])
  assert.deepEqual(plan.args.slice(5, 8), plan.rcArgs.slice(0), 'after the fixed flags')
  assert.equal(plan.env.npm_config_package_lock, 'false')
  assert.equal(plan.env.npm_config_save_exact, 'true')
  assert.equal(plan.env.npm_config_offline, 'true', "our own settings win over the repository's")
  const bare = installPlan(classic, { workRoot: '/work', offline: false, rc: { npmrc: {} } })
  assert.deepEqual(bare.rcArgs, ['--no-default-rc'])
  for (const [name, version, lockfile] of [
    ['yarn', '4.5.0', 'yarn.lock'],
    ['pnpm', '12.4.2', 'pnpm-lock.yaml'],
    ['npm', '11.19.1', 'package-lock.json'],
  ] as const) {
    const other = installPlan(repoOf(name, version, lockfile), {
      workRoot: '/work',
      offline: false,
      rc,
    })
    assert.deepEqual(other.rcArgs, [], name)
    assert.ok(
      !other.args.some((arg) => arg.startsWith('--use-yarnrc') || arg === '--no-default-rc'),
      name,
    )
    assert.equal(other.env.npm_config_package_lock, undefined, name)
  }
})

test("readRepoRc reads the root .yarnrc's path and the .npmrc's plain keys", async () => {
  const repo = makeRepo()
  const { paths } = await workWithTree(repo, {
    '.yarnrc': 'ignore-engines true\n',
    '.npmrc':
      '; note\n# note\npackage-lock=false\n save-exact = true \nregistry=$' +
      '{REGISTRY}\n@scope:registry=https://x.test/\n//x.test/:_authToken=abc\n',
  })
  assert.deepEqual(await readRepoRc(paths.src), {
    yarnrc: path.join(paths.src, '.yarnrc'),
    npmrc: { 'package-lock': 'false', 'save-exact': 'true' },
  })
  const none = await workWithTree(makeRepo({ id: 'plain' }))
  assert.deepEqual(await readRepoRc(none.paths.src), { npmrc: {} })
})

test('Yarn classic installs and rebuilds with the repository rc files, online and offline', async () => {
  const repo = makeRepo({
    install: { name: 'yarn', version: '1.22.22', lockfile: 'yarn.lock' },
    rebuild: ['esbuild'],
  })
  const { work, paths } = await workWithTree(repo, {
    '.yarnrc': 'ignore-engines true\n',
    '.npmrc': 'package-lock=false\n',
  })
  const deps = fakeDeps(async (call: Call) => {
    if (call.command === 'du') return finished(0, '1\tx')
    await installRunner(paths.src, '30.5.2')
    return finished(0)
  })
  await installRepo(repo, { workRoot: work, deps, isolation: await seatbeltHost(), now: NOW })
  await reinstallOffline(repo, { workRoot: work, deps, isolation: await seatbeltHost(), now: NOW })
  const yarnrc = path.join(paths.src, '.yarnrc')
  const runs = deps.calls.filter((call) => call.command !== 'du')
  assert.equal(runs.length, 4)
  for (const run of runs) {
    const args = run.args
    assert.ok(args.includes('--no-default-rc'))
    assert.equal(args[args.indexOf('--use-yarnrc') + 1], yarnrc)
    assert.equal(run.options.env.npm_config_package_lock, 'false')
  }
  assert.ok(runs[3]?.args.includes('rebuild'))
})

test("the manifest's extra install flags are appended, and one that is not a flag is refused", async () => {
  const ok = installPlan(
    makeRepo({
      install: {
        name: 'npm',
        version: '11.19.1',
        lockfile: 'package-lock.json',
        args: ['--legacy-peer-deps'],
      },
    }),
    { workRoot: '/work', offline: false },
  )
  assert.equal(ok.args.at(-1), '--legacy-peer-deps')
  assert.throws(
    () =>
      installPlan(
        makeRepo({
          install: {
            name: 'npm',
            version: '11.19.1',
            lockfile: 'package-lock.json',
            args: ['; rm -rf /'],
          },
        }),
        { workRoot: '/work', offline: false },
      ),
    hasCode('HARNESS_CORPUS_MANIFEST_INVALID'),
  )
})

test('findNodeModules finds the root and each package, never inside .git', async () => {
  const dir = await tempDir('nm')
  await writeTree(dir, {
    'node_modules/a/index.js': '',
    'packages/p/node_modules/b/index.js': '',
    '.git/node_modules/c/index.js': '',
  })
  assert.deepEqual(
    (await findNodeModules(dir)).map((found) => path.relative(dir, found)),
    ['node_modules', 'packages/p/node_modules'],
  )
})

test('the fingerprint covers node_modules content, symlink targets and nothing else', async () => {
  const dir = await tempDir('fp')
  await writeTree(dir, { 'node_modules/a/index.js': 'one', 'src/app.js': 'unrelated' })
  const first = await fingerprintTree(dir)
  assert.equal(first.hash, (await fingerprintTree(dir)).hash, 'stable')
  await writeFile(path.join(dir, 'src/app.js'), 'changed')
  assert.equal(
    (await fingerprintTree(dir)).hash,
    first.hash,
    'files outside node_modules do not count',
  )
  await writeFile(path.join(dir, 'node_modules/.modules.yaml'), `t: ${Date.now()}`)
  assert.equal((await fingerprintTree(dir)).hash, first.hash, 'a volatile file does not count')
  await writeFile(path.join(dir, 'node_modules/a/index.js'), 'two')
  const edited = await fingerprintTree(dir)
  assert.notEqual(edited.hash, first.hash)
  await symlink('a', path.join(dir, 'node_modules/link'))
  const linked = await fingerprintTree(dir)
  assert.notEqual(linked.hash, edited.hash)
  assert.equal(linked.files, edited.files + 1)
  await rm(path.join(dir, 'node_modules/link'))
  await symlink('b', path.join(dir, 'node_modules/link'))
  assert.notEqual((await fingerprintTree(dir)).hash, linked.hash, 'the link target counts')
})

test('installRepo runs the frozen install, checks the runner version and writes install.json', async () => {
  const repo = makeRepo()
  const { work, paths } = await workWithTree(repo)
  const deps = fakeDeps(async (call: Call) => {
    if (call.command === 'du') return finished(0, `2048\t${paths.dir}\n`)
    await installRunner(paths.src, '30.5.2')
    return finished(0, 'done', '', { wallMs: 1234 })
  })
  const record = await installRepo(repo, { workRoot: work, deps, now: NOW })
  assert.equal(record.id, 'demo')
  assert.equal(record.wallMs, 1234)
  assert.equal(record.installedAt, '2026-11-12T10:00:00.000Z')
  assert.deepEqual(record.runnerVersions, { demo: '30.5.2' })
  assert.equal(record.diskMb, 2)
  assert.equal(record.command[0], 'corepack', "the record never holds this machine's path")
  assert.deepEqual(record.packageManager, { name: 'npm', version: '11.19.1' })
  assert.ok(record.fingerprintFiles >= 2)
  const install = deps.calls.find((call) => call.command === FAKE_COREPACK)
  assert.equal(install?.options.cwd, paths.src)
  assert.equal(install?.options.env.npm_config_ignore_scripts, 'true')
  assert.deepEqual(await readInstallRecord(repo, work), record)
})

test('installRepo needs the extracted tree of this commit, and a lockfile to freeze', async () => {
  const repo = makeRepo()
  const work = await tempDir('install-none')
  await assert.rejects(
    installRepo(repo, { workRoot: work, deps: fakeDeps(() => finished(0)) }),
    hasCode('HARNESS_CORPUS_NOT_INSTALLED'),
  )
  const { install: _dropped, ...rest } = repo
  const noLock = { ...rest, install: { name: 'npm' as const, version: '11.19.1' } }
  await assert.rejects(
    installRepo(noLock, { workRoot: work, deps: fakeDeps(() => finished(0)) }),
    /commits no lockfile/,
  )
  const { work: other, paths } = await workWithTree(repo)
  await writeFile(paths.srcMarker, `${'9'.repeat(40)}\n`)
  await assert.rejects(
    installRepo(repo, { workRoot: other, deps: fakeDeps(() => finished(0)) }),
    /no extracted tree at/,
  )
})

test('a package manager that exits non-zero, or times out, is HARNESS_CORPUS_INSTALL_FAILED', async () => {
  const repo = makeRepo()
  const { work } = await workWithTree(repo)
  await assert.rejects(
    installRepo(repo, { workRoot: work, deps: fakeDeps(() => finished(1, '', 'ERESOLVE')) }),
    (error: unknown) =>
      hasCode('HARNESS_CORPUS_INSTALL_FAILED')(error) && String(error).includes('ERESOLVE'),
  )
  await assert.rejects(
    installRepo(repo, {
      workRoot: work,
      deps: fakeDeps(() => finished(null, '', '', { timedOut: true })),
    }),
    /timed out/,
  )
})

test('an installed runner that differs from the manifest fails the install and writes no record', async () => {
  const repo = makeRepo()
  const { work, paths } = await workWithTree(repo)
  const deps = fakeDeps(async () => {
    await installRunner(paths.src, '29.0.0')
    return finished(0)
  })
  await assert.rejects(
    installRepo(repo, { workRoot: work, deps }),
    /demo: jest 29.0.0 is installed, the manifest says 30.5.2/,
  )
  assert.equal(await readInstallRecord(repo, work), undefined)
})

test('a missing runner is reported with the subject it belongs to', async () => {
  const repo = makeRepo({ subjects: [makeSubject({ id: 'demo-a' })] })
  const { work } = await workWithTree(repo)
  await assert.rejects(
    installRepo(repo, { workRoot: work, deps: fakeDeps(() => finished(0)) }),
    /demo-a: .*jest is not installed/s,
  )
})

test('rebuild packages run with scripts on after the frozen install', async () => {
  const repo = makeRepo({
    install: { name: 'pnpm', version: '12.4.2', lockfile: 'pnpm-lock.yaml' },
    rebuild: ['esbuild'],
  })
  const { work, paths } = await workWithTree(repo)
  const deps = fakeDeps(async (call: Call) => {
    if (call.command === 'du') return finished(0, '1\tx')
    await installRunner(paths.src, '30.5.2')
    return finished(0, '', '', { wallMs: 10 })
  })
  const record = await installRepo(repo, {
    workRoot: work,
    deps,
    isolation: await seatbeltHost(),
    now: NOW,
  })
  const [frozen, rebuild] = deps.calls.filter((call) => call.command !== 'du')
  assert.equal(frozen?.command, FAKE_COREPACK, 'the install itself needs the network')
  assert.equal(frozen?.options.env.npm_config_ignore_scripts, 'true')
  // The rebuild runs the package's own scripts, so it runs under the sandbox.
  assert.equal(rebuild?.command, '/usr/bin/sandbox-exec')
  assert.deepEqual(rebuild?.args.slice(2), [FAKE_COREPACK, 'pnpm@12.4.2', 'rebuild', 'esbuild'])
  assert.equal(rebuild?.options.env.npm_config_ignore_scripts, 'false')
  assert.equal(record.wallMs, 20, 'the rebuild counts toward the install time')
})

test('in the bench container the rebuild runs as it is, with no profile', async () => {
  const repo = makeRepo({
    install: { name: 'pnpm', version: '12.4.2', lockfile: 'pnpm-lock.yaml' },
    rebuild: ['esbuild'],
  })
  const { work, paths } = await workWithTree(repo)
  const deps = fakeDeps(async (call: Call) => {
    if (call.command === 'du') return finished(0, '1\tx')
    await installRunner(paths.src, '30.5.2')
    return finished(0)
  })
  await installRepo(repo, { workRoot: work, deps, isolation: CONTAINER_HOST, now: NOW })
  const [, rebuild] = deps.calls.filter((call) => call.command !== 'du')
  assert.equal(rebuild?.command, FAKE_COREPACK)
  assert.deepEqual(rebuild?.args.slice(0, 3), ['pnpm@12.4.2', 'rebuild', 'esbuild'])
})

test('a Linux host outside the container refuses to rebuild third-party packages', async () => {
  const repo = makeRepo({ rebuild: ['sharp'] })
  const { work, paths } = await workWithTree(repo)
  const deps = fakeDeps(async () => {
    await installRunner(paths.src, '30.5.2')
    return finished(0)
  })
  await assert.rejects(
    installRepo(repo, { workRoot: work, deps, isolation: { platform: 'linux', env: {} } }),
    hasCode('HARNESS_CORPUS_NO_SANDBOX'),
  )
})

test('a repository with nothing to rebuild writes no sandbox profile for its online install', async () => {
  const repo = makeRepo()
  const { work, paths } = await workWithTree(repo)
  const deps = fakeDeps(async (call: Call) => {
    if (call.command === 'du') return finished(0, '1\tx')
    await installRunner(paths.src, '30.5.2')
    return finished(0)
  })
  await installRepo(repo, { workRoot: work, deps, now: NOW })
  assert.equal(
    deps.calls.some((call) => call.command === '/usr/bin/sandbox-exec'),
    false,
  )
  await assert.rejects(readFile(path.join(paths.dir, 'sandbox.sb')), { code: 'ENOENT' })
})

test('a failing rebuild names the package', async () => {
  const repo = makeRepo({ rebuild: ['sharp'] })
  const { work, paths } = await workWithTree(repo)
  let count = 0
  const deps = fakeDeps(async () => {
    count += 1
    if (count === 1) {
      await installRunner(paths.src, '30.5.2')
      return finished(0)
    }
    return finished(1, '', 'gyp ERR')
  })
  await assert.rejects(
    installRepo(repo, { workRoot: work, deps, isolation: await seatbeltHost() }),
    /rebuilding sharp exited 1/,
  )
})

test('readInstallRecord is undefined for no file or a malformed one', async () => {
  const repo = makeRepo()
  const { work, paths } = await workWithTree(repo)
  assert.equal(await readInstallRecord(repo, work), undefined)
  await mkdir(paths.dir, { recursive: true })
  await writeFile(paths.installRecord, JSON.stringify({ id: 'demo' }))
  assert.equal(await readInstallRecord(repo, work), undefined)
})

/** Installs through the fake, so there is a record to re-install against. */
async function installed(
  repo = makeRepo(),
  committed: Record<string, string> = {},
  madeByInstall: Record<string, string> = {},
) {
  const { work, paths } = await workWithTree(repo, committed)
  const files = { 'node_modules/dep/index.js': 'one' }
  const reinstall = async (content = files['node_modules/dep/index.js']) => {
    await installRunner(paths.src, '30.5.2')
    await writeTree(paths.src, { 'node_modules/dep/index.js': content, ...madeByInstall })
  }
  const first = fakeDeps(async (call: Call) => {
    if (call.command === 'du') return finished(0, '1\tx')
    await reinstall()
    return finished(0)
  })
  const record = await installRepo(repo, {
    workRoot: work,
    deps: first,
    isolation: await seatbeltHost(),
    now: NOW,
  })
  return { repo, work, paths, record, reinstall }
}

test('the offline re-install deletes node_modules, runs in the sandbox and checks the fingerprint', async () => {
  const { repo, work, paths, record, reinstall } = await installed()
  const seen: Call[] = []
  const deps = fakeDeps(async (call: Call) => {
    seen.push(call)
    await assert.rejects(
      readFile(path.join(paths.src, 'node_modules/dep/index.js')),
      'deleted first',
    )
    await reinstall()
    return finished(0, '', '', { wallMs: 77 })
  })
  const outcome = await reinstallOffline(repo, {
    workRoot: work,
    deps,
    isolation: await seatbeltHost(),
    now: NOW,
  })
  assert.equal(outcome.ok, true)
  assert.equal(outcome.fingerprint, record.fingerprint)
  assert.equal(outcome.wallMs, 77)
  const call = seen[0]
  assert.equal(call?.command, '/usr/bin/sandbox-exec')
  assert.equal(call?.args[0], '-p')
  assert.match(call?.args[1] ?? '', /pnpm-store-operation-locks-/, 'the install profile, inline')
  assert.equal(call?.args[2], FAKE_COREPACK)
  assert.ok(call?.args.includes('--offline'))
  assert.equal(call?.options.env.npm_config_offline, 'true')
  const stored = await readInstallRecord(repo, work)
  assert.equal(stored?.offline?.ok, true)
})

/** What the repository commits under a `node_modules`, a fixture no install makes again. */
const COMMITTED = {
  'fixtures/x/node_modules/pkg/index.js': 'committed',
  'fixtures/x/node_modules/pkg/lib/deep.js': 'deep',
}

/** The tarball of `files` and the index fetch writes beside it, put where the re-install reads them. */
async function placeTarball(paths: RepoPaths, files: Record<string, string>): Promise<void> {
  await copyFile(await makeTarball(await tempDir('install-tarball'), files), paths.tarball)
  await indexTarball(paths.tarball, await sha256OfFile(paths.tarball), defaultDeps, process.env)
}

/** Runs the offline re-install with a fake install that checks what is left of the tree first. */
async function reinstallChecking(
  { repo, work, reinstall }: Awaited<ReturnType<typeof installed>>,
  before: () => Promise<void>,
  log: (line: string) => void = () => {},
) {
  const deps = fakeDeps(async () => {
    await before()
    await reinstall()
    return finished(0)
  })
  return reinstallOffline(repo, {
    workRoot: work,
    deps,
    isolation: await seatbeltHost(),
    now: NOW,
    log,
  })
}

test("the offline re-install keeps the node_modules files the tarball holds, and deletes the install's beside them", async () => {
  const made = 'fixtures/x/node_modules/pkg/built.js'
  const state = await installed(makeRepo(), COMMITTED, { [made]: 'built' })
  const { paths, record } = state
  await placeTarball(paths, { 'package.json': '{}', 'package-lock.json': '{}', ...COMMITTED })
  const outcome = await reinstallChecking(state, async () => {
    await assert.rejects(readFile(path.join(paths.src, made)), 'the install made it: gone')
    await assert.rejects(readFile(path.join(paths.src, 'node_modules/dep/index.js')), 'gone')
    for (const [name, text] of Object.entries(COMMITTED)) {
      assert.equal(await readFile(path.join(paths.src, name), 'utf8'), text)
    }
  })
  assert.equal(outcome.fingerprint, record.fingerprint)
})

test('an index that lists files alone still protects the files and the directories above them', async () => {
  const state = await installed(makeRepo(), COMMITTED)
  const { paths } = state
  // `tar` given only the files writes no directory entries.
  const dir = await tempDir('install-files-only')
  const top = 'demo-abcdef0'
  await writeTree(path.join(dir, top), COMMITTED)
  const names = Object.keys(COMMITTED).map((name) => `${top}/${name}`)
  const made = spawnSync('tar', ['-czf', paths.tarball, '-C', dir, ...names], { encoding: 'utf8' })
  assert.equal(made.status, 0, made.stderr)
  await indexTarball(paths.tarball, await sha256OfFile(paths.tarball), defaultDeps, process.env)
  const entries = await rememberedEntries(paths.tarball)
  assert.ok(entries?.has('fixtures/x/node_modules/pkg/index.js'))
  assert.ok(!entries?.has('fixtures/x'), 'the index holds no directory entry')
  await reinstallChecking(state, async () => {
    for (const [name, text] of Object.entries(COMMITTED)) {
      assert.equal(await readFile(path.join(paths.src, name), 'utf8'), text)
    }
  })
})

test('with no tarball index the whole node_modules directories go, and a line says committed files are not protected', async () => {
  const state = await installed(makeRepo(), COMMITTED)
  const { paths } = state
  const lines: string[] = []
  await reinstallChecking(
    state,
    async () => {
      for (const name of Object.keys(COMMITTED)) {
        await assert.rejects(readFile(path.join(paths.src, name)), 'deleted with its directory')
      }
    },
    (line) => lines.push(line),
  ).catch((cause: unknown) => {
    // The fingerprint then differs (the committed files are gone), which is the failure the line warns of.
    assert.ok(hasCode('HARNESS_CORPUS_INSTALL_FAILED')(cause))
  })
  assert.equal(lines.length, 1)
  assert.match(lines[0] ?? '', /committed node_modules files are not protected/)
})

test('an offline re-install that gives another tree fails, and the record says so', async () => {
  const { repo, work, reinstall } = await installed()
  const deps = fakeDeps(async () => {
    await reinstall('two')
    return finished(0)
  })
  await assert.rejects(
    reinstallOffline(repo, { workRoot: work, deps, isolation: await seatbeltHost(), now: NOW }),
    /gave another tree/,
  )
  assert.equal(await readInstallRecord(repo, work), undefined, 'not installed any more')
})

test('an offline re-install whose package manager fails reports its output', async () => {
  const { repo, work } = await installed()
  await assert.rejects(
    reinstallOffline(repo, {
      workRoot: work,
      deps: fakeDeps(() => finished(1, '', 'ENOTCACHED')),
      isolation: await seatbeltHost(),
      now: NOW,
    }),
    /exited 1:\nENOTCACHED[\s\S]*run "corpus install demo" again/,
  )
})

test('a failed offline re-install leaves the repository not installed, so a run refuses it', async () => {
  const { repo, work, paths } = await installed()
  assert.notEqual(await readInstallRecord(repo, work), undefined)
  await assert.rejects(
    reinstallOffline(repo, {
      workRoot: work,
      deps: fakeDeps(() => finished(1, '', 'Operation not permitted')),
      isolation: await seatbeltHost(),
      now: NOW,
    }),
    hasCode('HARNESS_CORPUS_INSTALL_FAILED'),
  )
  await assert.rejects(readFile(path.join(paths.src, 'node_modules/dep/index.js')))
  assert.equal(await readInstallRecord(repo, work), undefined)
  await assert.rejects(readFile(paths.installRecord), 'install.json is gone')
})

test('an offline re-install that throws after deleting node_modules leaves no record either', async () => {
  const { repo, work } = await installed(makeRepo({ rebuild: ['sharp'] }))
  const deps = fakeDeps(async (call: Call) => {
    if (call.args.includes('rebuild')) return finished(1, '', 'rebuild failed')
    return finished(0)
  })
  await assert.rejects(
    reinstallOffline(repo, { workRoot: work, deps, isolation: await seatbeltHost(), now: NOW }),
    /rebuilding sharp/,
  )
  assert.equal(await readInstallRecord(repo, work), undefined)
})

test('the offline re-install needs an install record first', async () => {
  const repo = makeRepo()
  const { work } = await workWithTree(repo)
  await assert.rejects(
    reinstallOffline(repo, { workRoot: work, deps: fakeDeps(() => finished(0)) }),
    hasCode('HARNESS_CORPUS_NOT_INSTALLED'),
  )
})

test('a record of another commit, or of a tree extracted from another commit, is not installed', async () => {
  const { repo, work, paths } = await installed()
  assert.equal((await readInstallRecord(repo, work))?.sha, repo.sha)
  // A re-pin: the manifest names another commit while install.json is still the old one's.
  const moved = { ...repo, sha: `abcdef0${'2'.repeat(33)}` }
  assert.equal(await readInstallRecord(moved, work), undefined)
  // The record names this commit, but the extracted tree is another one (or has no marker).
  await writeFile(paths.srcMarker, `${moved.sha}\n`)
  assert.equal(await readInstallRecord(repo, work), undefined)
  await rm(paths.srcMarker)
  assert.equal(await readInstallRecord(repo, work), undefined)
})

test('fingerprintTree reads a bounded number of files at once and gives the same hash', async () => {
  const dir = await tempDir('fingerprint-pool')
  const files: Record<string, string> = {}
  for (let i = 0; i < 200; i++) files[`node_modules/pkg/f${i}.js`] = `file ${i}`
  await writeTree(dir, files)
  const expected = await fingerprintTree(dir)
  let open = 0
  let most = 0
  let calls = 0
  const limited = await fingerprintTree(dir, {
    concurrency: 8,
    digestFile: async (file) => {
      calls++
      open++
      most = Math.max(most, open)
      await new Promise((resolve) => setImmediate(resolve))
      open--
      const bytes = await readFile(file)
      return { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
    },
  })
  assert.equal(calls, 200)
  assert.ok(most <= 8, `${most} files were open at once`)
  assert.ok(most > 1, 'they are read in parallel')
  assert.deepEqual(limited, expected)
})

test('the offline re-install rebuilds the same packages, so the fingerprints agree', async () => {
  const repo = makeRepo({ rebuild: ['sharp'] })
  const { work, paths } = await workWithTree(repo)
  const install = async (call: Call) => {
    if (call.command === 'du') return finished(0, '1\tx')
    await installRunner(paths.src, '30.5.2')
    // The rebuild's own output, which only the rebuild step makes.
    if (call.args.includes('rebuild')) {
      await writeTree(paths.src, { 'node_modules/sharp/build/sharp.node': 'binary' })
    }
    return finished(0)
  }
  const record = await installRepo(repo, {
    workRoot: work,
    deps: fakeDeps(install),
    isolation: await seatbeltHost(),
    now: NOW,
  })
  const seen: Call[] = []
  const outcome = await reinstallOffline(repo, {
    workRoot: work,
    deps: fakeDeps((call) => {
      seen.push(call)
      return install(call)
    }),
    isolation: await seatbeltHost(),
    now: NOW,
  })
  assert.equal(outcome.fingerprint, record.fingerprint)
  assert.equal(outcome.ok, true)
  assert.equal(seen.length, 2, 'the install and one rebuild')
  assert.equal(seen[1]?.command, '/usr/bin/sandbox-exec', 'the rebuild is sandboxed too')
  assert.ok(seen[1]?.args.includes('rebuild'))
})

test('fingerprintTree gives the hash the stat-and-stream version gave, small files and large alike', async () => {
  const dir = await tempDir('fingerprint-same')
  await writeTree(dir, {
    'node_modules/a/index.js': 'small',
    'node_modules/a/empty.js': '',
    'node_modules/b/big.bin': 'x'.repeat(5000),
  })
  await symlink('index.js', path.join(dir, 'node_modules/a/link.js'))
  // The previous implementation: the size from `stat`, the hash from a stream, every file.
  const lines: string[] = []
  for (const file of ['a/index.js', 'a/empty.js', 'b/big.bin']) {
    const full = path.join(dir, 'node_modules', file)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(full)) hash.update(chunk as Buffer)
    lines.push(`f\0node_modules/${file}\0${(await stat(full)).size}\0${hash.digest('hex')}`)
  }
  lines.push('l\0node_modules/a/link.js\0index.js', 'd\0node_modules/a', 'd\0node_modules/b')
  const expected = createHash('sha256')
  for (const line of lines.toSorted(compareStrings)) expected.update(`${line}\n`)
  const hex = expected.digest('hex')
  assert.equal((await fingerprintTree(dir)).hash, hex)
  // A small-file limit under 5000 sends big.bin down the streaming branch.
  const streamed = await fingerprintTree(dir, {
    digestFile: (file) => digestFile(file, 100),
  })
  assert.equal(streamed.hash, hex)
  assert.equal(streamed.files, 6)
})

test('a corepack.js path runs under this Node, installs and rebuilds with the manager first', async () => {
  const js = '/opt/corepack/dist/corepack.js'
  const repo = makeRepo({
    install: { name: 'pnpm', version: '12.4.2', lockfile: 'pnpm-lock.yaml' },
    rebuild: ['esbuild'],
  })
  const { work, paths } = await workWithTree(repo)
  const base = fakeDeps(async (call: Call) => {
    if (call.command === 'du') return finished(0, '1\tx')
    await installRunner(paths.src, '30.5.2')
    return finished(0)
  })
  const record = await installRepo(repo, {
    workRoot: work,
    deps: { ...base, resolveCorepack: async () => js },
    isolation: CONTAINER_HOST,
    now: NOW,
  })
  const [frozen, rebuild] = base.calls.filter((call) => call.command !== 'du')
  assert.equal(frozen?.command, process.execPath)
  assert.deepEqual(frozen?.args.slice(0, 3), [js, 'pnpm@12.4.2', 'install'])
  assert.equal(rebuild?.command, process.execPath)
  assert.deepEqual(rebuild?.args, [js, 'pnpm@12.4.2', 'rebuild', 'esbuild'])
  assert.equal(record.command[0], 'corepack')
})

test('a plan spawns the corepack it is given, by absolute path, for every manager', () => {
  for (const [name, version, lockfile] of [
    ['pnpm', '12.4.2', 'pnpm-lock.yaml'],
    ['npm', '11.19.1', 'package-lock.json'],
    ['yarn', '1.22.22', 'yarn.lock'],
    ['yarn', '4.9.1', 'yarn.lock'],
  ] as const) {
    const plan = installPlan(makeRepo({ install: { name, version, lockfile } }), {
      workRoot: '/work',
      offline: false,
      corepack: FAKE_COREPACK,
    })
    assert.equal(plan.command, FAKE_COREPACK)
    assert.equal(plan.args[0], `${name}@${version}`)
  }
})

test('an install whose corepack cannot be found fails with the install code before spawning', async () => {
  const repo = makeRepo()
  const { work } = await workWithTree(repo)
  const deps = fakeDeps(() => finished(0))
  const failing = {
    ...deps,
    resolveCorepack: async () => {
      throw new HarnessError('HARNESS_CORPUS_INSTALL_FAILED', 'corepack was not found')
    },
  }
  await assert.rejects(
    installRepo(repo, { workRoot: work, deps: failing, now: NOW }),
    hasCode('HARNESS_CORPUS_INSTALL_FAILED'),
  )
  assert.equal(deps.calls.length, 0)
})

test('the fingerprint lists links that leave the tree by their text, so an outside link re-installs to the same hash', async () => {
  const dir = await tempDir('fingerprint-outside')
  await writeTree(dir, { 'cache/links/jest/index.js': 'x' })
  await mkdir(path.join(dir, 'packages/pkg/node_modules'), { recursive: true })
  await symlink('../../../cache/links/jest', path.join(dir, 'packages/pkg/node_modules/jest'))
  const first = await fingerprintTree(dir)
  assert.ok(
    first.lines.some((line) =>
      line.includes('l\0packages/pkg/node_modules/jest\0../../../cache/links/jest'),
    ),
  )
  await rm(path.join(dir, 'packages/pkg/node_modules/jest'))
  await symlink('../../../cache/links/jest', path.join(dir, 'packages/pkg/node_modules/jest'))
  assert.equal((await fingerprintTree(dir)).hash, first.hash)
})

test("the install writes the fingerprint's lines next to install.json, sorted", async () => {
  const { paths, record } = await installed()
  const listing = (await readFile(paths.installFiles, 'utf8')).split('\n').filter((l) => l !== '')
  assert.equal(listing.length, record.fingerprintFiles)
  assert.deepEqual(listing, listing.toSorted(compareStrings))
  assert.ok(
    listing.includes(
      `f\tnode_modules/dep/index.js\t3\t${createHash('sha256').update('one').digest('hex')}`,
    ),
  )
})

test('an offline re-install that gives another tree names the changed, added and removed paths', async () => {
  const repo = makeRepo()
  const { work, paths } = await workWithTree(repo)
  const initial = async (changed: boolean) => {
    await installRunner(paths.src, '30.5.2')
    await writeTree(paths.src, { 'node_modules/dep/index.js': changed ? 'two' : 'one' })
    await mkdir(path.join(paths.src, 'node_modules/.bin'), { recursive: true })
    if (!changed) await symlink('../dep/index.js', path.join(paths.src, 'node_modules/.bin/dep'))
    else await writeTree(paths.src, { 'node_modules/extra/new.js': 'n' })
  }
  await installRepo(repo, {
    workRoot: work,
    deps: fakeDeps(async (call: Call) => {
      if (call.command === 'du') return finished(0, '1\tx')
      await initial(false)
      return finished(0)
    }),
    isolation: await seatbeltHost(),
    now: NOW,
  })
  await assert.rejects(
    reinstallOffline(repo, {
      workRoot: work,
      deps: fakeDeps(async () => {
        await initial(true)
        return finished(0)
      }),
      isolation: await seatbeltHost(),
      now: NOW,
    }),
    (error: unknown) => {
      assert.ok(error instanceof HarnessError)
      for (const line of [
        'changed node_modules/dep/index.js',
        'removed node_modules/.bin/dep',
        'added node_modules/extra/new.js',
        'added node_modules/extra',
      ])
        assert.ok(error.message.includes(line), `${line}\n${error.message}`)
      return true
    },
  )
})

test('a path with trailing whitespace, a tab or a newline that did not change is not reported', () => {
  const lines = [
    'd\0node_modules',
    `f\0node_modules/trail \0${1}\0aa`,
    `f\0node_modules/tab\tname\0${1}\0bb`,
    `f\0node_modules/new\nline\0${1}\0cc`,
    'l\0node_modules/link \0../x ',
  ]
  assert.equal(describeFingerprintDiff(fingerprintListing(lines), lines), '')
  const changed = [...lines]
  changed[1] = `f\0node_modules/trail \0${2}\0aa`
  changed[3] = `f\0node_modules/new\nline\0${1}\0dd`
  assert.equal(
    describeFingerprintDiff(fingerprintListing(lines), changed),
    'changed node_modules/trail \nchanged node_modules/new\nline',
  )
})

test('the named differences stop at 20 and say how many more', () => {
  const recorded = fingerprintListing(
    Array.from(
      { length: 25 },
      (_, i) => `f\0node_modules/p${String(i).padStart(2, '0')}\0${1}\0aa`,
    ),
  )
  const text = describeFingerprintDiff(recorded, [])
  assert.equal(text.split('\n').length, 21)
  assert.ok(text.startsWith('removed node_modules/p00'))
  assert.ok(text.endsWith('... and 5 more'))
})

const sha256Of = (text: string): string => createHash('sha256').update(text).digest('hex')

const REGISTRY_LOCK = JSON.stringify({
  lockfileVersion: 3,
  packages: {
    '': {},
    'node_modules/a': { version: '1.0.0', resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz' },
  },
})

/** A work directory whose extracted tree has no lockfile, and a corpus directory that may hold one. */
async function overlayWork(
  committed: string | undefined,
  extra: Partial<CorpusRepo['install']> = {},
) {
  const repo = makeRepo({
    install: {
      name: 'npm',
      version: '11.19.1',
      lockfile: 'package-lock.json',
      overlay: { before: '2026-10-30T00:00:00Z', sha256: sha256Of(committed ?? '') },
      ...extra,
    },
  })
  const work = await tempDir('install-overlay')
  const corpusDir = await tempDir('install-overlay-committed')
  const paths = repoPaths(work, repo)
  await writeTree(paths.src, { 'package.json': '{}' })
  await writeFile(paths.srcMarker, `${repo.sha}\n`)
  if (committed !== undefined) await writeTree(corpusDir, { 'demo/package-lock.json': committed })
  return { repo, work, corpusDir, paths }
}

test('a repository with no lockfile and a committed one gets it copied into the tree before the frozen install', async () => {
  const { repo, work, corpusDir, paths } = await overlayWork('{"lockfileVersion":3}')
  let seen: string | undefined
  const deps = fakeDeps(async (call) => {
    if (call.command !== FAKE_COREPACK) return undefined
    seen = await readFile(path.join(paths.src, 'package-lock.json'), 'utf8')
    await installRunner(paths.src, '30.5.2')
    return finished(0)
  })
  const record = await installRepo(repo, { workRoot: work, corpusDir, deps })
  assert.equal(seen, '{"lockfileVersion":3}', 'the lockfile was in the tree when npm ran')
  const install = deps.calls.find((call) => call.command === FAKE_COREPACK)
  assert.deepEqual(install?.args.slice(0, 2), ['npm@11.19.1', 'ci'])
  assert.ok(
    install?.args.includes('--package-lock=true'),
    "the repository's own package-lock=false must not make npm ignore the committed file",
  )
  assert.equal(record.overlaySha256, repo.install.overlay?.sha256, 'the record knows the overlay')
  assert.deepEqual(await readInstallRecord(repo, work), record)
})

test('an install made from another lockfile counts as not installed', async () => {
  const { repo, work, corpusDir, paths } = await overlayWork('{"lockfileVersion":3}')
  const deps = fakeDeps(async (call) => {
    if (call.command !== FAKE_COREPACK) return undefined
    await installRunner(paths.src, '30.5.2')
    return finished(0)
  })
  await installRepo(repo, { workRoot: work, corpusDir, deps })
  const relocked = {
    ...repo,
    install: {
      ...repo.install,
      overlay: { before: '2026-10-30T00:00:00Z', sha256: 'b'.repeat(64) },
    },
  }
  assert.equal(await readInstallRecord(relocked, work), undefined)
})

test('an overlay whose file is not committed, or was edited, is refused and runs nothing', async () => {
  const missing = await overlayWork(undefined)
  const deps = fakeDeps(() => finished(0))
  await assert.rejects(
    installRepo(missing.repo, { workRoot: missing.work, corpusDir: missing.corpusDir, deps }),
    (error: unknown) =>
      hasCode('HARNESS_CORPUS_MANIFEST_INVALID')(error) && /corpus lock demo/.test(String(error)),
  )
  const edited = await overlayWork('{"lockfileVersion":3}')
  await writeFile(path.join(edited.corpusDir, 'demo', 'package-lock.json'), '{"lockfileVersion":2}')
  await assert.rejects(
    installRepo(edited.repo, { workRoot: edited.work, corpusDir: edited.corpusDir, deps }),
    (error: unknown) =>
      hasCode('HARNESS_CORPUS_MANIFEST_INVALID')(error) && /corpus lock demo/.test(String(error)),
  )
  assert.equal(deps.calls.length, 0)
})

function lockingDeps(paths: { src: string }, lock = REGISTRY_LOCK, onRun?: () => Promise<void>) {
  return fakeDeps(async (call) => {
    if (call.command !== FAKE_COREPACK) return undefined
    await onRun?.()
    await writeFile(path.join(paths.src, 'package-lock.json'), lock)
    return finished(0)
  })
}

test('lockRepo resolves from the registry alone: pinned flags last, empty user and global config, the repository .npmrc set aside', async () => {
  const { repo, work, corpusDir, paths } = await overlayWork(undefined, {
    args: ['--legacy-peer-deps'],
  })
  await writeFile(path.join(paths.src, '.npmrc'), 'registry=https://example.invalid/\n')
  let npmrcDuring: boolean | undefined
  const deps = lockingDeps(paths, REGISTRY_LOCK, async () => {
    npmrcDuring = await stat(path.join(paths.src, '.npmrc')).then(
      () => true,
      () => false,
    )
  })
  const target = await lockRepo(repo, { workRoot: work, corpusDir, deps })
  assert.equal(target, path.join(corpusDir, 'demo', 'package-lock.json'))
  assert.equal(await readFile(target, 'utf8'), REGISTRY_LOCK)
  assert.equal(npmrcDuring, false, 'npm did not see the repository .npmrc')
  assert.equal(
    await readFile(path.join(paths.src, '.npmrc'), 'utf8'),
    'registry=https://example.invalid/\n',
  )
  const call = deps.calls.find((candidate) => candidate.command === FAKE_COREPACK)
  const args = call?.args ?? []
  assert.deepEqual(args.slice(0, 3), ['npm@11.19.1', 'install', '--legacy-peer-deps'])
  assert.deepEqual(args.slice(3, 8), [
    '--package-lock-only',
    '--ignore-scripts',
    '--package-lock=true',
    '--no-audit',
    '--no-fund',
  ])
  assert.ok(args.includes('--before=2026-10-30T00:00:00Z'))
  assert.ok(args.includes('--registry=https://registry.npmjs.org/'))
  const userconfig = args.find((arg) => arg.startsWith('--userconfig='))
  const globalconfig = args.find((arg) => arg.startsWith('--globalconfig='))
  assert.ok(userconfig !== undefined && globalconfig !== undefined)
  for (const flag of [userconfig, globalconfig]) {
    assert.equal(await readFile(flag.slice(flag.indexOf('=') + 1), 'utf8'), '', 'an empty file')
  }
  await assert.rejects(stat(path.join(paths.src, 'package-lock.json')), { code: 'ENOENT' })
})

test('lockRepo refuses a lockfile that names a package from anywhere but the registry', async () => {
  for (const resolved of [
    'git+ssh://git@host/x.git#abc',
    'https://example.invalid/a.tgz',
    'file:../a',
  ]) {
    const { repo, work, corpusDir, paths } = await overlayWork(undefined)
    const lock = JSON.stringify({
      packages: { '': {}, 'node_modules/a': { version: '1.0.0', resolved } },
    })
    await assert.rejects(
      lockRepo(repo, { workRoot: work, corpusDir, deps: lockingDeps(paths, lock) }),
      (error: unknown) =>
        hasCode('HARNESS_CORPUS_INSTALL_FAILED')(error) && String(error).includes('node_modules/a'),
    )
    await assert.rejects(stat(path.join(corpusDir, 'demo', 'package-lock.json')), {
      code: 'ENOENT',
    })
  }
})

test('lockRepo refuses a repository with no overlay, a missing tree and a failed npm', async () => {
  const { repo, work, corpusDir } = await overlayWork(undefined)
  const deps = fakeDeps(() => finished(1, '', 'ETARGET'))
  await assert.rejects(
    lockRepo(makeRepo(), { workRoot: work, corpusDir, deps }),
    /no install.overlay/,
  )
  await assert.rejects(
    lockRepo(repo, { workRoot: work, corpusDir, deps }),
    (error: unknown) =>
      hasCode('HARNESS_CORPUS_INSTALL_FAILED')(error) && String(error).includes('ETARGET'),
  )
  await assert.rejects(
    lockRepo(repo, { workRoot: await tempDir('lock-none'), corpusDir, deps }),
    hasCode('HARNESS_CORPUS_NOT_INSTALLED'),
  )
})

test('lockRepo leaves an installed tree and its lockfile alone and says to clean it first', async () => {
  const { repo, work, corpusDir, paths } = await overlayWork('{"lockfileVersion":3}')
  await writeFile(path.join(paths.src, 'package-lock.json'), '{"lockfileVersion":3}')
  await writeFile(paths.installRecord, '{}\n')
  const deps = fakeDeps(() => finished(0))
  await assert.rejects(
    lockRepo(repo, { workRoot: work, corpusDir, deps }),
    (error: unknown) =>
      hasCode('HARNESS_CORPUS_INSTALL_FAILED')(error) && /corpus clean demo/.test(String(error)),
  )
  assert.equal(
    await readFile(path.join(paths.src, 'package-lock.json'), 'utf8'),
    '{"lockfileVersion":3}',
  )
  assert.equal(deps.calls.length, 0)
})
