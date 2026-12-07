// `prepareCandidate` over a written checkout and work root, with a fake packer and a fake pnpm
// (`fakeDeps`): nothing is packed, installed or fetched.
import { readdir, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, expect, test } from 'provino'
import { HarnessError } from '../errors.ts'
import { resolveRunnerPackage } from '../runner-package.ts'
import { prepareCandidate, staleBuilds } from './candidate.ts'
import { type Call, fakeDeps, finished, tempDir, writeTree } from './test-support.ts'

const VERSION = '0.1.0-rc.9'
const BUILT = new Date('2026-12-01T10:00:00Z')
const BEFORE = new Date('2026-12-01T09:00:00Z')
const AFTER = new Date('2026-12-01T11:00:00Z')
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
    'packages/harness/package.json': manifest('@provino/harness', { private: true }),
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

/** A packer that writes both tarballs (their bytes from `bytes`) and a pnpm that installs `provino`. */
function machine(bytes: { text: string }, install = finished(0)) {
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
      // pnpm's layout: the package lives in its store directory and is linked from node_modules.
      await writeTree(path.join(call.options.cwd, 'node_modules'), {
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
  expect(pnpm?.options.cwd).toBe(install.dir)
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
