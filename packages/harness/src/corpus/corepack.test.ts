// How the corepack executable is found: mise first, then the parent's PATH, never a mise shim.
import assert from 'node:assert/strict'
import { test } from 'provino'
import { HarnessError } from '../errors.ts'
import { corepackCommand, resolveCorepack } from './corepack.ts'

const REAL = '/home/me/.local/share/mise/installs/npm-corepack/0.36.0/bin/corepack'
const SHIM = '/home/me/.local/share/mise/shims/corepack'

function lookup(options: {
  mise?: string | undefined
  path?: string
  runnable?: readonly string[]
  links?: Record<string, string>
  env?: Record<string, string>
}) {
  const seen: string[] = []
  const logged: string[] = []
  return {
    seen,
    logged,
    log: (line: string) => logged.push(line),
    version: async () => '0.36.0',
    env: { HOME: '/home/me', PATH: options.path ?? '', ...options.env } as NodeJS.ProcessEnv,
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

test('with no mise the first corepack on the PATH is spawned as found, and a line says so', async () => {
  const options = lookup({
    mise: undefined,
    path: '/nope:/usr/local/bin:/usr/bin',
    runnable: ['/usr/local/bin/corepack', '/usr/bin/corepack'],
    links: { '/usr/local/bin/corepack': '/opt/corepack/dist/corepack.js' },
  })
  assert.equal(await resolveCorepack(options), '/usr/local/bin/corepack')
  assert.equal(options.logged.length, 1)
  assert.match(options.logged[0] ?? '', /\/usr\/local\/bin\/corepack.*0\.36\.0/)
})

test("mise's answer logs nothing", async () => {
  const options = lookup({ mise: REAL, runnable: [REAL] })
  await resolveCorepack(options)
  assert.deepEqual(options.logged, [])
})

test('a PATH entry that links to the mise executable is a shim, wherever it lives', async () => {
  await assert.rejects(
    resolveCorepack(
      lookup({
        path: '/opt/shims',
        runnable: ['/opt/shims/corepack'],
        links: { '/opt/shims/corepack': '/usr/local/bin/mise' },
      }),
    ),
    (error: unknown) => error instanceof HarnessError,
  )
})

test('MISE_SHIMS_DIR names the shims directory', async () => {
  await assert.rejects(
    resolveCorepack(
      lookup({
        path: '/opt/shims',
        env: { MISE_SHIMS_DIR: '/opt/shims' },
        runnable: ['/opt/shims/corepack'],
      }),
    ),
    (error: unknown) => error instanceof HarnessError,
  )
})

test('a .js path runs under this Node, any other path as it is', () => {
  assert.deepEqual(corepackCommand('/opt/corepack/dist/corepack.js', ['pnpm@1']), {
    command: process.execPath,
    args: ['/opt/corepack/dist/corepack.js', 'pnpm@1'],
  })
  assert.deepEqual(corepackCommand(REAL, ['pnpm@1']), { command: REAL, args: ['pnpm@1'] })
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
