// A warm hit never loads the project's transformer: with the real ts-jest, babel-jest and @swc/jest
// in child processes (V8, `require` and the transform cache are per process), the second run reads
// every module URL Node loads and none is under the transformer's package, nor under `typescript`.
// Changing one input of the key then loads it.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, test } from 'provino'

const fixture = fileURLToPath(new URL('../../fixtures/jest-host/', import.meta.url)).replace(
  /\/$/,
  '',
)
const child = fileURLToPath(new URL('./test-warm-child.ts', import.meta.url))
// Git-ignored, and inside the repository so a project's own presets resolve (the boundaries scan skips it).
const work = join(fixture, '.work')
const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

interface Outcome {
  readonly urls: readonly string[]
  readonly loads: number
  readonly fromCache: boolean
  readonly code: string
}

const tools = {
  'ts-jest': {
    module: fileURLToPath(import.meta.resolve('ts-jest')),
    options: { tsconfig: 'tsconfig.json', diagnostics: false },
    packages: ['/node_modules/ts-jest/', '/node_modules/typescript/', '/ts-jest@'],
    // Changing it changes the key: the tsconfig the transformer is given.
    edit: (dir: string) =>
      writeFileSync(
        join(dir, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            module: 'commonjs',
            target: 'es2021',
            strict: true,
            esModuleInterop: true,
            skipLibCheck: true,
            types: [],
          },
        }),
      ),
  },
  'babel-jest': {
    module: fileURLToPath(import.meta.resolve('babel-jest')),
    options: {},
    packages: ['/babel-jest/', '/@babel/core/'],
    edit: (dir: string) =>
      writeFileSync(
        join(dir, 'babel.config.json'),
        JSON.stringify({
          presets: ['@babel/preset-typescript'],
          plugins: ['@babel/plugin-transform-modules-commonjs'],
          comments: false,
        }),
      ),
  },
  '@swc/jest': {
    module: fileURLToPath(import.meta.resolve('@swc/jest')),
    options: { jsc: { parser: { syntax: 'typescript' }, target: 'es2022' } },
    packages: ['/@swc/jest/', '/@swc/core/'],
    edit: (dir: string) =>
      writeFileSync(
        join(dir, '.swcrc'),
        JSON.stringify({ jsc: { parser: { syntax: 'typescript' } } }),
      ),
  },
} as const

function project(): string {
  mkdirSync(work, { recursive: true })
  const dir = mkdtempSync(join(work, 'warm-'))
  dirs.push(dir)
  cpSync(join(fixture, 'src'), join(dir, 'src'), { recursive: true })
  for (const name of ['tsconfig.json', 'babel.config.json'])
    cpSync(join(fixture, name), join(dir, name))
  return dir
}

function run(dir: string, name: keyof typeof tools, cacheDir: string): Outcome {
  const tool = tools[name]
  const file = join(dir, 'src/greeter.ts')
  const result = spawnSync(
    process.execPath,
    [
      '--conditions=provino-source',
      child,
      JSON.stringify({
        root: dir,
        file,
        source: 'export const greeting: string = "hi"\n',
        module: tool.module,
        options: tool.options,
        cacheDir,
        config: { rootDir: dir, cwd: dir, id: 'warm' },
      }),
    ],
    { cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test' } },
  )
  if (result.status !== 0) throw new Error(`child failed: ${result.stderr}`)
  return JSON.parse(result.stdout)
}

describe('a warm hit with the real transformers', () => {
  for (const name of Object.keys(tools) as (keyof typeof tools)[]) {
    test(`${name}: nothing of the transformer loads on the second run, and one changed input loads it`, () => {
      const dir = project()
      const cacheDir = join(dir, '.cache')
      const tool = tools[name]
      const cold = run(dir, name, cacheDir)
      expect(cold.fromCache).toBe(false)
      expect(cold.loads).toBe(1)
      expect(cold.urls.some((url) => tool.packages.some((part) => url.includes(part)))).toBe(true)

      const warm = run(dir, name, cacheDir)
      expect(warm.fromCache).toBe(true)
      expect(warm.loads).toBe(0)
      expect(warm.code).toBe(cold.code)
      const loaded = warm.urls.filter((url) => tool.packages.some((part) => url.includes(part)))
      expect(loaded).toEqual([])
      expect(warm.urls.some((url) => url.includes('/typescript/'))).toBe(false)

      tool.edit(dir)
      const edited = run(dir, name, cacheDir)
      expect(edited.fromCache).toBe(false)
      expect(edited.loads).toBe(1)
    })
  }
})

describe('a stand-in project', () => {
  test('never loads ts-jest or typescript, on the first run or a warm one', () => {
    const dir = project()
    // The nearest package.json above the project is the fixture's, which keeps ts-jest. This one
    // is nearer and leaves the key at its default.
    writeFileSync(join(dir, 'package.json'), '{"name":"stand-in-project"}')
    const cacheDir = join(dir, '.cache')
    const tool = tools['ts-jest']
    const cold = run(dir, 'ts-jest', cacheDir)
    expect(cold.fromCache).toBe(false)
    expect(cold.loads).toBe(0)
    const warm = run(dir, 'ts-jest', cacheDir)
    expect(warm.fromCache).toBe(true)
    expect(warm.loads).toBe(0)
    expect(warm.code).toBe(cold.code)
    for (const outcome of [cold, warm]) {
      expect(
        outcome.urls.filter((url) => tool.packages.some((part) => url.includes(part))),
      ).toEqual([])
      expect(outcome.urls.some((url) => url.includes('/typescript/'))).toBe(false)
    }
  })
})
