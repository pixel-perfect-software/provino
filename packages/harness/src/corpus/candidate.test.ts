// `prepareCandidate` over a written checkout and work root, with a fake packer and a fake pnpm
// (`fakeDeps`): nothing is packed, installed or fetched.
import { readdir, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, expect, test } from 'provino'
import { HarnessError } from '../errors.ts'
import { resolveRunnerPackage } from '../runner-package.ts'
import { prepareCandidate, staleBuilds } from './candidate.ts'
import { type Call, fakeDeps, finished, tempDir, writeTree } from './test-support.ts'

const VERSION = '0.1.0-rc.9'
const BUILT = new Date('2026-12-01T10:00:00Z')
const BEFORE = new Date('2026-12-01T09:00:00Z')
const AFTER = new Date('2026-12-01T11:00:00Z')
const LATER = new Date('2026-12-01T12:00:00Z')
const made: string[] = []

afterAll(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true })
})

/** A checkout with `provino` and its Jest add-on built after their sources, and a private package. */
async function checkout(): Promise<string> {
  const root = await tempDir('candidate-root')
  made.push(root)
  const manifest = (name: string, extra: object = {}) =>
    JSON.stringify({ name, version: VERSION, scripts: { build: 'tsdown' }, ...extra })
  await writeTree(root, {
    'packages/provino/package.json': manifest('provino'),
    'packages/provino/src/cli.ts': 'export {}\n',
    'packages/provino/dist/cli.js': '',
    'packages/dialect-jest/package.json': manifest('@provino/dialect-jest'),
    'packages/dialect-jest/src/index.ts': 'export {}\n',
    'packages/dialect-jest/dist/index.js': '',
    // Private: never packed, so never held to a build.
    'packages/harness/package.json': manifest('@provino/harness', { private: true, scripts: {} }),
    'packages/harness/src/cli.ts': 'export {}\n',
  })
  for (const file of ['provino/src/cli.ts', 'dialect-jest/src/index.ts']) {
    await utimes(path.join(root, 'packages', file), BEFORE, BEFORE)
  }
  for (const file of ['provino/dist/cli.js', 'dialect-jest/dist/index.js']) {
    await utimes(path.join(root, 'packages', file), BUILT, BUILT)
  }
  return root
}

const isPack = (call: Call): boolean => call.args.includes('pack')
const isInstall = (call: Call): boolean => call.args.includes('install')

/** A built package of the checkout: its source at `AFTER` and its own dist after that. */
async function addBuilt(
  root: string,
  dir: string,
  name: string,
  extra: object = {},
): Promise<void> {
  await writeTree(root, {
    [`packages/${dir}/package.json`]: JSON.stringify({
      name,
      version: VERSION,
      scripts: { build: 'tsdown' },
      ...extra,
    }),
    [`packages/${dir}/src/index.ts`]: 'export {}\n',
    [`packages/${dir}/dist/index.js`]: '',
  })
  await utimes(path.join(root, `packages/${dir}/src/index.ts`), AFTER, AFTER)
  await utimes(path.join(root, `packages/${dir}/dist/index.js`), LATER, LATER)
}

/**
 * A packer that writes both tarballs (their bytes from `bytes`) and a pnpm that installs `provino`
 * and its Jest add-on (`dialect: false` leaves the add-on out; `delayMs` slows the install).
 */
function machine(
  bytes: { text: string },
  install = finished(0),
  options: { dialect?: boolean; delayMs?: number } = {},
) {
  return fakeDeps(async (call) => {
    if (isPack(call)) {
      const out = call.args[call.args.indexOf('--out') + 1] ?? ''
      await writeTree(out, {
        [`provino-${VERSION}.tgz`]: `provino ${bytes.text}`,
        [`provino-dialect-jest-${VERSION}.tgz`]: `dialect ${bytes.text}`,
      })
      return finished(0)
    }
    if (isInstall(call) && install.exitCode === 0) {
      if (options.delayMs !== undefined) await sleep(options.delayMs)
      // pnpm's layout: the package lives in its store directory and is linked from node_modules.
      await writeTree(path.join(call.options.cwd, 'node_modules'), {
        ...(options.dialect === false
          ? {}
          : {
              '@provino/dialect-jest/package.json': JSON.stringify({
                name: '@provino/dialect-jest',
                version: VERSION,
              }),
            }),
        'provino/package.json': JSON.stringify({
          name: 'provino',
          version: VERSION,
          bin: { provino: './dist/cli.js' },
        }),
        'provino/dist/cli.js': '',
      })
    }
    return install
  })
}

async function work(): Promise<string> {
  const dir = await tempDir('candidate-work')
  made.push(dir)
  return dir
}

test('packs the checkout, installs provino and its Jest add-on from their tarballs under node_modules, and leaves no pack directory', async () => {
  const [root, workRoot] = [await checkout(), await work()]
  const deps = machine({ text: 'a' })
  const install = await prepareCandidate({ workRoot, deps, root, env: {} })
  expect(install.reused).toBe(false)
  expect(install.version).toBe(VERSION)
  expect(path.dirname(install.dir)).toBe(path.join(workRoot, '_provino'))
  expect(await readdir(path.dirname(install.dir))).toEqual([path.basename(install.dir)])
  const pack = deps.calls.find(isPack)
  expect(pack?.args.slice(0, 2)).toEqual([path.join(root, 'tooling/packaging/src/cli.ts'), 'pack'])
  expect(pack?.options.cwd).toBe(root)
  const pnpm = deps.calls.find(isInstall)
  expect(path.dirname(pnpm?.options.cwd ?? '')).toBe(path.dirname(install.dir))
  expect(pnpm?.args.slice(-3)).toEqual(['install', '--ignore-workspace', '--prefer-offline'])
  const manifest = JSON.parse(await readFile(path.join(install.dir, 'package.json'), 'utf8'))
  expect(manifest.dependencies).toEqual({
    provino: `file:./tarballs/provino-${VERSION}.tgz`,
    '@provino/dialect-jest': `file:./tarballs/provino-dialect-jest-${VERSION}.tgz`,
  })
  const bin = await realpath(resolveRunnerPackage('provino', install.dir).bin)
  expect(bin.split(path.sep)).toContain('node_modules')
})

test('a repeat read of the same build reuses the install; a new build installs beside it', async () => {
  const [root, workRoot] = [await checkout(), await work()]
  const bytes = { text: 'a' }
  const first = await prepareCandidate({ workRoot, deps: machine(bytes), root, env: {} })
  const again = machine(bytes)
  const second = await prepareCandidate({ workRoot, deps: again, root, env: {} })
  expect(second).toEqual({ ...first, reused: true })
  expect(again.calls.filter(isInstall)).toEqual([])
  bytes.text = 'b'
  const third = await prepareCandidate({ workRoot, deps: machine(bytes), root, env: {} })
  expect(third.reused).toBe(false)
  expect(third.dir).not.toBe(first.dir)
})

test('a missing dist is refused before anything is packed: run pnpm build first', async () => {
  const [root, workRoot] = [await checkout(), await work()]
  await rm(path.join(root, 'packages/dialect-jest/dist'), { recursive: true })
  const deps = machine({ text: 'a' })
  const error = await prepareCandidate({ workRoot, deps, root, env: {} }).catch((e: unknown) => e)
  expect(error).toBeInstanceOf(HarnessError)
  expect(String((error as HarnessError).message)).toMatch(
    /@provino\/dialect-jest has no dist.*run pnpm build first/,
  )
  expect(deps.calls).toEqual([])
})

test('a source edited after the build is refused; an edited test, which the build leaves out, is not', async () => {
  const root = await checkout()
  const test = path.join(root, 'packages/provino/src/cli.test.ts')
  await writeFile(test, '')
  await utimes(test, AFTER, AFTER)
  expect(await staleBuilds(root)).toEqual([])
  await utimes(path.join(root, 'packages/provino/src/cli.ts'), AFTER, AFTER)
  expect(await staleBuilds(root)).toEqual([
    `provino's dist is older than ${path.join('packages', 'provino', 'src', 'cli.ts')}`,
  ])
  const deps = machine({ text: 'a' })
  await expect(prepareCandidate({ workRoot: await work(), deps, root, env: {} })).rejects.toThrow(
    /run pnpm build first/,
  )
  expect(deps.calls).toEqual([])
})

test('a failed install says so with its output, and the next read installs again', async () => {
  const [root, workRoot] = [await checkout(), await work()]
  const bytes = { text: 'a' }
  await expect(
    prepareCandidate({
      workRoot,
      deps: machine(bytes, finished(1, 'ERR_PNPM_FETCH_404 nope')),
      root,
      env: {},
    }),
  ).rejects.toThrow(/installing the packed Provino in .* exited 1:\nERR_PNPM_FETCH_404 nope/)
  const deps = machine(bytes)
  const install = await prepareCandidate({ workRoot, deps, root, env: {} })
  expect(install.reused).toBe(false)
  expect(deps.calls.filter(isInstall)).toHaveLength(1)
})

test('a pack that wrote no tarball for a package is an error naming it', async () => {
  const [root, workRoot] = [await checkout(), await work()]
  const deps = fakeDeps(() => finished(0))
  await expect(prepareCandidate({ workRoot, deps, root, env: {} })).rejects.toThrow(
    `packing wrote no provino-${VERSION}.tgz for provino`,
  )
})

test('provino inlines every built package: a newer source in one is refused naming provino, though its own dist is fresh, private ones too', async () => {
  for (const [dir, name, extra] of [
    ['core', '@provino/core', {}],
    ['api', '@provino/api', { private: true }],
  ] as const) {
    const root = await checkout()
    await addBuilt(root, dir, name, extra)
    expect(await staleBuilds(root)).toEqual([
      `provino's dist is older than ${path.join('packages', dir, 'src', 'index.ts')}`,
    ])
    const deps = machine({ text: 'a' })
    await expect(prepareCandidate({ workRoot: await work(), deps, root, env: {} })).rejects.toThrow(
      /provino's dist is older than/,
    )
    expect(deps.calls).toEqual([])
  }
})

test('the install is made in a directory of its own and renamed to its key; two reads at once end with one intact install', async () => {
  const [root, workRoot] = [await checkout(), await work()]
  const bytes = { text: 'a' }
  const [one, two] = [
    machine(bytes, finished(0), { delayMs: 30 }),
    machine(bytes, finished(0), { delayMs: 30 }),
  ]
  const [a, b] = await Promise.all([
    prepareCandidate({ workRoot, deps: one, root, env: {} }),
    prepareCandidate({ workRoot, deps: two, root, env: {} }),
  ])
  expect(a.dir).toBe(b.dir)
  expect(path.basename(a.dir)).toBe(a.key)
  const cwds = [...one.calls, ...two.calls].filter(isInstall).map((call) => call.options.cwd)
  expect(cwds).not.toContain(a.dir)
  expect(new Set(cwds).size).toBe(cwds.length)
  expect(await readdir(path.dirname(a.dir))).toEqual([a.key])
  for (const install of [a, b]) {
    expect(
      (await realpath(resolveRunnerPackage('provino', install.dir).bin)).split(path.sep),
    ).toContain('node_modules')
  }
})

test('a finished install whose node_modules is gone is installed again, not read broken', async () => {
  const [root, workRoot] = [await checkout(), await work()]
  const bytes = { text: 'a' }
  const first = await prepareCandidate({ workRoot, deps: machine(bytes), root, env: {} })
  await rm(path.join(first.dir, 'node_modules'), { recursive: true })
  const deps = machine(bytes)
  const second = await prepareCandidate({ workRoot, deps, root, env: {} })
  expect(second).toEqual({ ...first, reused: false })
  expect(deps.calls.filter(isInstall)).toHaveLength(1)
  expect(resolveRunnerPackage('provino', second.dir).version).toBe(VERSION)
})

test('the add-on must resolve from provino, whatever hoisting pnpm is set to: installed with hoist off, refused when it is missing', async () => {
  const [root, workRoot] = [await checkout(), await work()]
  const install = await prepareCandidate({ workRoot, deps: machine({ text: 'a' }), root, env: {} })
  expect(await readFile(path.join(install.dir, '.npmrc'), 'utf8')).toBe('hoist=false\n')
  expect(await readFile(path.join(install.dir, 'pnpm-workspace.yaml'), 'utf8')).toBe(
    'hoist: false\n',
  )
  const bare = machine({ text: 'b' }, finished(0), { dialect: false })
  await expect(prepareCandidate({ workRoot, deps: bare, root, env: {} })).rejects.toThrow(
    /@provino\/dialect-jest/,
  )
})

test('only the two packages the read installs are packed, and the install records its key', async () => {
  const [root, workRoot] = [await checkout(), await work()]
  const deps = machine({ text: 'a' })
  const install = await prepareCandidate({ workRoot, deps, root, env: {} })
  const pack = deps.calls.find(isPack)
  expect(pack?.args).toContain('--only')
  const only = pack?.args.flatMap((arg, i) => (pack.args[i - 1] === '--only' ? [arg] : []))
  expect(only).toEqual(['provino', '@provino/dialect-jest'])
  expect(install.key).toMatch(/^[0-9a-f]{16}$/)
})
