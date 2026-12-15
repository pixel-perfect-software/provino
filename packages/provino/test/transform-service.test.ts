// D305: a project's transformers load once a run, in the coordinator's transform service thread and
// never in a worker. The counting transformer appends the process and thread that loaded it to a
// file; a transformer that exits only when it runs in a thread ends the service, and the workers
// carry on by transforming for themselves.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'provino'
import { childEnv, readLoadLogs, scratch, spawnCli, whenFileEnds } from './support.ts'

const POOLS = {
  forks: ['-w', '4'],
  threads: ['--workerThreads', '-w', '4'],
  inline: ['-i'],
} as const

function put(dir: string, path: string, text: string): void {
  mkdirSync(join(dir, path, '..'), { recursive: true })
  writeFileSync(join(dir, path), text)
}

/** A 12-file Jest project whose `.js` files go through `transformer`, written as text. */
function project(transformer: (log: string) => string): { dir: string; log: string } {
  const dir = scratch('provino-transform-service-')
  const log = join(dir, 'loads.txt')
  writeFileSync(log, '')
  put(dir, 'package.json', '{"type":"commonjs"}\n')
  put(dir, 'transformer.cjs', transformer(log))
  put(
    dir,
    'jest.config.json',
    JSON.stringify({
      rootDir: '.',
      testEnvironment: 'node',
      transform: { '\\.js$': join(dir, 'transformer.cjs') },
    }),
  )
  put(dir, 'src/lib.js', 'exports.double = (n) => n * 2\n')
  for (let i = 0; i < 12; i++) {
    put(
      dir,
      `src/t${i}.test.js`,
      `const { double } = require('./lib')\ntest('doubles', () => { expect(double(${i})).toBe(${i * 2}) })\n`,
    )
  }
  return { dir, log }
}

const counting = (log: string): string => `
const { appendFileSync } = require('node:fs')
const { threadId } = require('node:worker_threads')
appendFileSync(${JSON.stringify(log)}, process.pid + ' ' + threadId + '\\n')
module.exports = { process: (code) => ({ code }) }
`

const loadsOf = (log: string): string[] => readFileSync(log, 'utf8').split('\n').filter(Boolean)

async function run(dir: string, pool: readonly string[]) {
  const result = await spawnCli(['jest', '-c', 'jest.config.json', '--ci', ...pool], { cwd: dir })
  assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr + result.stdout, /Tests:\s+12 passed, 12 total/)
  return result
}

describe("the transform service loads a project's transformers once a run", () => {
  for (const [name, pool] of Object.entries(POOLS)) {
    it(`an unknown transformer loads once, in a thread of the coordinator, on ${name}`, async () => {
      const { dir, log } = project(counting)
      await run(dir, pool)
      const loads = loadsOf(log)
      assert.equal(loads.length, 1, loads.join('; '))
      assert.notEqual(loads[0]?.split(' ')[1], '0', 'it was loaded in a thread, not a main thread')
      // The second run: every file is cached, and still one load (the key of an unknown transformer
      // is its own), never one per worker.
      await run(dir, pool)
      assert.equal(loadsOf(log).length, 2, 'the second run loads it once more')
    })
  }

  it('a transformer that ends the service thread leaves the run to its workers, with one warning', async () => {
    const { dir, log } = project(
      (path) => `
const { appendFileSync } = require('node:fs')
const { isMainThread } = require('node:worker_threads')
appendFileSync(${JSON.stringify(path)}, process.pid + ' ' + (isMainThread ? 'main' : 'thread') + '\\n')
module.exports = {
  process: (code) => {
    if (!isMainThread) process.exit(3)
    return { code }
  },
}
`,
    )
    const result = await run(dir, POOLS.forks)
    const warnings = (result.stderr.match(/the transform service for .* stopped/g) ?? []).length
    assert.equal(warnings, 1, result.stderr)
    const loads = loadsOf(log)
    assert.ok(
      loads.some((line) => line.endsWith(' thread')),
      'the service loaded it',
    )
    assert.ok(
      loads.some((line) => line.endsWith(' main')),
      'a worker loaded it after the exit',
    )
  })

  it('a recognised transformer (ts-jest) loads in the coordinator and in no worker, and not at all when warm', async () => {
    const fixture = fileURLToPath(new URL('../../transform/fixtures/jest-host', import.meta.url))
    const work = join(fixture, '.work')
    mkdirSync(work, { recursive: true })
    const dir = mkdtempSync(join(work, 'service-'))
    whenFileEnds(() => rmSync(dir, { recursive: true, force: true }))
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
        transform: {
          '^.+\\.tsx?$': ['ts-jest', { tsconfig: 'tsconfig.json', diagnostics: false }],
        },
      }),
    )
    for (let i = 0; i < 6; i++) {
      put(dir, `src/t${i}.test.ts`, `test('t', () => { expect(${i}).toBe(${i}) })\n`)
    }
    const loaded = async (): Promise<readonly string[]> => {
      const logs = scratch('provino-transform-service-loads-')
      const result = await spawnCli(['jest', '-c', 'jest.config.json', '--ci', '-w', '3'], {
        cwd: dir,
        baseEnv: childEnv(['load-recorder'], { PROVINO_LOAD_LOG: logs }),
      })
      assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`)
      // The processes that loaded ts-jest, by what each ran as.
      return readLoadLogs(logs)
        .filter((log) => log.urls.some((url) => url.includes('/ts-jest/') && url.endsWith('.js')))
        .map((log) => log.main)
    }
    const cold = await loaded()
    assert.ok(cold.length <= 1, `ts-jest loaded in ${cold.length} processes: ${cold.join(', ')}`)
    for (const main of cold) assert.doesNotMatch(main, /bootstrap/, 'a worker loaded ts-jest')
    assert.deepEqual(await loaded(), [], 'the warm run loads ts-jest nowhere')
  })
})
