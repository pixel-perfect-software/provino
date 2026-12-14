// End to end: the transform cache key of a project's ts-jest is Provino's own, so a warm run's
// workers never load ts-jest (nor the TypeScript compiler it builds), and an edit to a file the test
// only reaches through a type import loads it again and its tests still pass. Every process the
// run starts records the modules it loads (`load-recorder.ts`, `module.registerHooks`).
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, it } from 'provino'
import { childEnv, readLoadLogs, scratch, spawnCli } from './support.ts'

const FIXTURE: string = fileURLToPath(
  new URL('../../transform/fixtures/jest-host', import.meta.url),
)
// Git-ignored, and inside the repository so the project's `ts-jest` resolves from its root.
const WORK = join(FIXTURE, '.work')

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function put(dir: string, path: string, text: string): void {
  mkdirSync(join(dir, path, '..'), { recursive: true })
  writeFileSync(join(dir, path), text)
}

function project(): string {
  mkdirSync(WORK, { recursive: true })
  const dir = mkdtempSync(join(WORK, 'key-'))
  dirs.push(dir)
  put(dir, 'package.json', '{"type":"commonjs"}\n')
  put(
    dir,
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        module: 'commonjs',
        target: 'es2022',
        strict: true,
        skipLibCheck: true,
        types: [],
      },
    }),
  )
  put(
    dir,
    'jest.config.json',
    JSON.stringify({
      rootDir: '.',
      transform: { '^.+\\.tsx?$': ['ts-jest', { tsconfig: 'tsconfig.json', diagnostics: false }] },
    }),
  )
  put(dir, 'src/types.ts', 'export type Greeting = string\n')
  put(
    dir,
    'src/greet.ts',
    "import type { Greeting } from './types'\nexport const greet = (name: string): Greeting => `hi ${name}`\n",
  )
  put(
    dir,
    'src/greet.test.ts',
    "import { greet } from './greet'\ntest('greets', () => { expect(greet('a')).toBe('hi a') })\n",
  )
  return dir
}

/** One `provino jest` run, and every module URL every process of it loaded. */
async function run(dir: string): Promise<readonly string[]> {
  const logs = scratch('provino-transform-key-')
  const result = await spawnCli(['jest', '-c', 'jest.config.json', '--ci'], {
    cwd: dir,
    baseEnv: childEnv(['load-recorder'], { PROVINO_LOAD_LOG: logs }),
  })
  assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr + result.stdout, /Tests:\s+1 passed, 1 total/)
  return readLoadLogs(logs).flatMap((log) => log.urls)
}

const loadsTsJest = (urls: readonly string[]): boolean =>
  urls.some((url) => url.includes('/ts-jest/') && url.endsWith('.js'))
const loadsCompiler = (urls: readonly string[]): boolean =>
  urls.some((url) => url.includes('/typescript/lib/typescript.js'))

describe('the transform cache key of ts-jest', () => {
  it('a warm run loads neither ts-jest nor TypeScript, and an edited type file loads it again', async () => {
    const dir = project()
    const cold = await run(dir)
    assert.equal(loadsTsJest(cold), true, 'the cold run loads ts-jest')
    assert.equal(loadsCompiler(cold), true, 'and the compiler')

    const warm = await run(dir)
    assert.equal(loadsTsJest(warm), false, 'the warm run loads no ts-jest')
    assert.equal(loadsCompiler(warm), false, 'and no compiler')

    // A file the test reaches only through `import type`: ts-jest type-checks, so the key covers it.
    put(dir, 'src/types.ts', 'export type Greeting = string | number\n')
    const edited = await run(dir)
    assert.equal(loadsTsJest(edited), true, 'an edit to an imported type file loads ts-jest again')

    const again = await run(dir)
    assert.equal(loadsTsJest(again), false, 'and the run after it is warm')
  })
})
