// How the corepack executable is found: mise first, then the parent's PATH, never a mise shim.
import assert from 'node:assert/strict'
import { test } from 'provino'
import { HarnessError } from '../errors.ts'
import { resolveCorepack } from './corepack.ts'

const REAL = '/home/me/.local/share/mise/installs/npm-corepack/0.36.0/node_modules/.bin/corepack'
const SHIM = '/home/me/.local/share/mise/shims/corepack'

function lookup(options: {
  mise?: string | undefined
  path?: string
  runnable?: readonly string[]
  links?: Record<string, string>
}) {
  const seen: string[] = []
  return {
    seen,
    env: { HOME: '/home/me', PATH: options.path ?? '' } as NodeJS.ProcessEnv,
    mise: async () => {
      seen.push('mise')
      return options.mise
    },
    isExecutable: async (file: string) => (options.runnable ?? [REAL, SHIM]).includes(file),
    realpath: async (file: string) => options.links?.[file] ?? file,
  }
}

test("mise's answer wins over the PATH", async () => {
  const found = await resolveCorepack(
    lookup({ mise: REAL, path: '/usr/local/bin', runnable: [REAL, '/usr/local/bin/corepack'] }),
  )
  assert.equal(found, REAL)
})

test('with no mise the first corepack on the PATH is used, symlinks resolved', async () => {
  const found = await resolveCorepack(
    lookup({
      mise: undefined,
      path: '/nope:/opt/bin:/usr/bin',
      runnable: ['/opt/bin/corepack', '/usr/bin/corepack'],
      links: { '/opt/bin/corepack': '/opt/corepack/dist/corepack.js' },
    }),
  )
  assert.equal(found, '/opt/corepack/dist/corepack.js')
})

test('a path inside the mise shims directory is refused, whoever offers it', async () => {
  const found = await resolveCorepack(
    lookup({
      mise: SHIM,
      path: `/home/me/.local/share/mise/shims:/usr/bin`,
      runnable: [SHIM, '/usr/bin/corepack'],
    }),
  )
  assert.equal(found, '/usr/bin/corepack')
  await assert.rejects(
    resolveCorepack(
      lookup({ mise: undefined, path: '/home/me/.local/share/mise/shims', runnable: [SHIM] }),
    ),
    (error: unknown) => error instanceof HarnessError,
  )
})

test('a PATH entry that links into the shims is refused too', async () => {
  await assert.rejects(
    resolveCorepack(
      lookup({
        path: '/opt/bin',
        runnable: ['/opt/bin/corepack'],
        links: { '/opt/bin/corepack': SHIM },
      }),
    ),
    (error: unknown) => error instanceof HarnessError,
  )
})

test('nothing found is the install error, and it says to run mise install', async () => {
  await assert.rejects(
    resolveCorepack(lookup({ path: '/usr/bin', runnable: [] })),
    (error: unknown) => {
      return (
        error instanceof HarnessError &&
        error.code === 'HARNESS_CORPUS_INSTALL_FAILED' &&
        error.message.includes('mise install')
      )
    },
  )
})
