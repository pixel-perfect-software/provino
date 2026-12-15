// D305: a project's transformers load once a run, in the coordinator's transform service thread and
// never in a worker. The counting transformer appends the process and thread that loaded it to a
// file; a transformer that exits only when it runs in a thread ends the service, and the workers
// carry on by transforming for themselves.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'provino'
import { childEnv, type LoadLog, readLoadLogs, scratch, spawnCli, whenFileEnds } from './support.ts'

const POOLS = {
  forks: ['-w', '4'],
  threads: ['--workerThreads', '-w', '4'],
  inline: ['-i'],
} as const

function put(dir: string, path: string, text: string): void {
  mkdirSync(join(dir, path, '..'), { recursive: true })
  writeFileSync(join(dir, path), text)
}

/**
 * A 12-file Jest project whose `.js` files go through `transformer`, written as text. Each test
 * file notes the worker it ran in (`workers.txt`); with `barrier` the first file of each worker
 * waits (up to 15 s) until a second worker has noted itself, so a run shows two workers.
 */
function project(
  transformer: (log: string) => string,
  options: { readonly barrier?: boolean; readonly globalSetup?: string } = {},
): { dir: string; log: string; workers: string } {
  const dir = scratch('provino-transform-service-')
  const log = join(dir, 'loads.txt')
  const workers = join(dir, 'workers.txt')
  writeFileSync(log, '')
  writeFileSync(workers, '')
  if (options.barrier === true) writeFileSync(`${workers}.barrier`, '')
  put(dir, 'package.json', '{"type":"commonjs"}\n')
  put(dir, 'transformer.cjs', transformer(log))
  if (options.globalSetup !== undefined) put(dir, 'setup.cjs', options.globalSetup)
  put(
    dir,
    'jest.config.json',
    JSON.stringify({
      rootDir: '.',
      testEnvironment: 'node',
      transform: { '\\.js$': join(dir, 'transformer.cjs') },
      ...(options.globalSetup === undefined ? {} : { globalSetup: join(dir, 'setup.cjs') }),
    }),
  )
  put(dir, 'src/lib.js', 'exports.double = (n) => n * 2\n')
  const note = noteWorker(workers, options.barrier === true)
  for (let i = 0; i < 12; i++) {
    put(
      dir,
      `src/t${i}.test.js`,
      `${note}const { double } = require('./lib')\ntest('doubles', () => { expect(double(${i})).toBe(${i * 2}) })\n`,
    )
  }
  return { dir, log, workers }
}

/** What a test file runs first: notes its worker, and with `barrier` waits for a second one. */
function noteWorker(workers: string, barrier: boolean): string {
  const wait = barrier
    ? `for (let i = 0; i < 300 && new Set(fs.readFileSync(${JSON.stringify(workers)}, 'utf8').split('\\n').filter(Boolean)).size < 2; i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)\n`
    : ''
  return `const fs = require('node:fs')
const { threadId } = require('node:worker_threads')
fs.appendFileSync(${JSON.stringify(workers)}, process.pid + ':' + threadId + '\\n')
${wait}`
}

const workersOf = (workers: string): Set<string> =>
  new Set(readFileSync(workers, 'utf8').split('\n').filter(Boolean))

/** The role of the thread that runs a transformer: the service's thread names its hosted directory. */
const ROLE = `
const { isMainThread, workerData } = require('node:worker_threads')
const role = isMainThread ? 'main' : workerData && workerData.hostedDir !== undefined ? 'service' : 'pool'
`

const counting = (log: string): string => `
const { appendFileSync } = require('node:fs')
${ROLE}
appendFileSync(${JSON.stringify(log)}, process.pid + ' ' + role + '\\n')
module.exports = { process: (code) => ({ code }) }
`

const loadsOf = (log: string): string[] => readFileSync(log, 'utf8').split('\n').filter(Boolean)

async function run(dir: string, pool: readonly string[], recordTo?: string) {
  const result = await spawnCli(['jest', '-c', 'jest.config.json', '--ci', ...pool], {
    cwd: dir,
    ...(recordTo === undefined
      ? {}
      : { baseEnv: childEnv(['load-recorder'], { PROVINO_LOAD_LOG: recordTo }) }),
  })
  assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr + result.stdout, /Tests:\s+12 passed, 12 total/)
  return result
}

const noWarning = (output: string): void => {
  assert.doesNotMatch(output, /the transform service for .* stopped/, 'the service stopped')
  assert.doesNotMatch(output, /workers transform on their own/, 'a worker fell back')
}

describe("the transform service loads a project's transformers once a run", () => {
  for (const [name, pool] of Object.entries(POOLS)) {
    it(`an unknown transformer loads once, in the service's thread of the coordinator, on ${name}`, async () => {
      const { dir, log, workers } = project(counting, { barrier: name !== 'inline' })
      const recorded = scratch('provino-transform-service-pids-')
      const first = await run(dir, pool, recorded)
      noWarning(first.stderr + first.stdout)
      const loads = loadsOf(log)
      assert.equal(loads.length, 1, loads.join('; '))
      // The load is the coordinator's own process, in the service's thread: not in any worker's
      // process, and not in a pool thread of a threads run.
      const coordinator = readLoadLogs(recorded).filter((log) => /\/cli\.[jt]s$/.test(log.main))
      assert.equal(coordinator.length, 1, 'the CLI process was recorded once')
      assert.equal(loads[0], `${coordinator[0]?.pid} service`)
      assert.ok(
        name === 'inline' || workersOf(workers).size >= 2,
        `workers that ran: ${[...workersOf(workers)].join(', ')}`,
      )
      // The second run: every file is cached, and still one load (the key of an unknown transformer
      // is its own), never one per worker.
      // (A later run plans fewer workers from this one's timings, so nothing waits for a second.)
      rmSync(`${workers}.barrier`, { force: true })
      await run(dir, pool)
      assert.equal(loadsOf(log).length, 2, 'the second run loads it once more')
    })
  }

  for (const [name, pool] of Object.entries(POOLS)) {
    it(`a transformer that ends the service thread leaves the run to its workers, with one warning, on ${name}`, async () => {
      const { dir, log } = project(
        (path) => `
const { appendFileSync } = require('node:fs')
${ROLE}
appendFileSync(${JSON.stringify(path)}, process.pid + ' ' + role + '\\n')
module.exports = {
  process: (code) => {
    if (role === 'service') process.exit(3)
    return { code }
  },
}
`,
      )
      const result = await run(dir, pool)
      const warnings = (result.stderr.match(/the transform service for .* stopped/g) ?? []).length
      assert.equal(warnings, 1, result.stderr)
      const loads = loadsOf(log)
      assert.ok(
        loads.some((line) => line.endsWith(' service')),
        'the service loaded it',
      )
      // After the exit a worker loaded it itself: in this process's main thread (inline), in a
      // pool thread, or in a worker process of its own (forks).
      assert.ok(
        loads.some((line) => !line.endsWith(' service')),
        `a worker loaded it after the exit: ${loads.join('; ')}`,
      )
    })
  }

  it('two setups get a service each, and a worker asks the one its file is for', async () => {
    const { dir, log } = project(counting)
    const tag = (who: string): string => `
const { appendFileSync } = require('node:fs')
${ROLE}
appendFileSync(${JSON.stringify(log)}, '${who} ' + role + '\\n')
module.exports = { process: (code) => ({ code: code + '\\nglobalThis.__who = ' + JSON.stringify('${who}') }) }
`
    put(dir, 'a.cjs', tag('A'))
    put(dir, 'b.cjs', tag('B'))
    for (const [side, who] of [
      ['a', 'A'],
      ['b', 'B'],
    ] as const) {
      put(dir, `${side}/lib.js`, 'exports.n = 1\n')
      put(
        dir,
        `${side}/x.test.js`,
        `const { n } = require('./lib')\ntest('is ${who}', () => { expect(n).toBe(1); expect(globalThis.__who).toBe('${who}') })\n`,
      )
    }
    const base = JSON.parse(readFileSync(join(dir, 'jest.config.json'), 'utf8')) as Record<
      string,
      unknown
    >
    put(
      dir,
      'jest.config.json',
      JSON.stringify({
        projects: [
          {
            ...base,
            displayName: 'a',
            testMatch: ['**/a/x.test.js'],
            transform: { '\\.js$': join(dir, 'a.cjs') },
          },
          {
            ...base,
            displayName: 'b',
            testMatch: ['**/b/x.test.js'],
            transform: { '\\.js$': join(dir, 'b.cjs') },
          },
        ],
      }),
    )
    const result = await spawnCli(['jest', '-c', 'jest.config.json', '--ci', '-w', '2'], {
      cwd: dir,
    })
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`)
    noWarning(result.stderr)
    const loads = loadsOf(log).map((line) => line.split(' ').slice(-2).join(' '))
    assert.deepEqual(
      loads.filter((line) => line.startsWith('A ')),
      ['A service'],
    )
    assert.deepEqual(
      loads.filter((line) => line.startsWith('B ')),
      ['B service'],
    )
  })

  it('a global setup that sets the environment decides what the service makes', async () => {
    const { dir } = project(
      () =>
        `module.exports = { process: (code) => ({ code: code + '\\nglobalThis.__mode = ' + JSON.stringify(process.env.BABEL_ENV) }) }`,
      {
        globalSetup: `module.exports = async () => { process.env.BABEL_ENV = 'from-global-setup' }\n`,
      },
    )
    put(
      dir,
      'src/t0.test.js',
      "test('mode', () => { expect(globalThis.__mode).toBe('from-global-setup') })\n",
    )
    const result = await spawnCli(['jest', '-c', 'jest.config.json', '--ci', '-w', '2', 'src/t0'], {
      cwd: dir,
    })
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`)
    noWarning(result.stderr)
  })

  it('a run with --coverage through a service transformer reports the files it instruments', async () => {
    const { dir, log } = project(counting)
    const result = await spawnCli(
      [
        'jest',
        '-c',
        'jest.config.json',
        '--ci',
        '-w',
        '2',
        '--coverage',
        '--collectCoverageFrom=src/lib.js',
        '--coverageReporters=json-summary',
      ],
      { cwd: dir },
    )
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`)
    noWarning(result.stderr)
    assert.equal(loadsOf(log).length, 1, loadsOf(log).join('; '))
    const summary = JSON.parse(
      readFileSync(join(dir, 'coverage/coverage-summary.json'), 'utf8'),
    ) as Record<string, { statements: { total: number; covered: number } }>
    const lib = summary[join(dir, 'src/lib.js')]
    assert.ok(lib !== undefined, Object.keys(summary).join(', '))
    assert.ok(lib.statements.total >= 1 && lib.statements.covered >= 1, JSON.stringify(lib))
  })
})

/** The TypeScript package's own entry, the one file only a process that compiles loads. */
const TYPESCRIPT = '/typescript/lib/typescript.js'

/** The processes of a recorded run that loaded `file`, with the role of the loading thread. */
function loaders(logs: readonly LoadLog[], file: (url: string) => boolean) {
  return logs.flatMap((log) => {
    const hits = log.loads.filter(({ url }) => file(url))
    return hits.length === 0
      ? []
      : [{ main: log.main, roles: new Set(hits.map(({ role }) => role)) }]
  })
}

describe('what loads a transformer is the coordinator, in no worker', () => {
  const tsJestLoads = (url: string): boolean => url.includes('/ts-jest/') && url.endsWith('.js')

  async function recordedRun(dir: string, args: readonly string[]): Promise<readonly LoadLog[]> {
    const logs = scratch('provino-transform-service-loads-')
    const result = await spawnCli(['jest', '-c', 'jest.config.json', '--ci', ...args], {
      cwd: dir,
      baseEnv: childEnv(['load-recorder'], { PROVINO_LOAD_LOG: logs }),
    })
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`)
    return readLoadLogs(logs)
  }

  it('ts-jest, kept by its project, loads once cold in the coordinator and in no worker, and not when warm', async () => {
    const fixture = fileURLToPath(new URL('../../transform/fixtures/jest-host', import.meta.url))
    const work = join(fixture, '.work')
    mkdirSync(work, { recursive: true })
    const dir = mkdtempSync(join(work, 'service-'))
    whenFileEnds(() => rmSync(dir, { recursive: true, force: true }))
    // `tsJest: 'run'` keeps ts-jest itself: with the default, Provino compiles the files and
    // ts-jest would load nowhere at all, which proves nothing about the service.
    put(dir, 'package.json', '{"type":"commonjs","provino":{"tsJest":"run"}}\n')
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
    const cold = await recordedRun(dir, ['-w', '3'])
    // The recorder saw the workers (their bootstrap is each one's main module)...
    assert.ok(
      cold.some((log) => /bootstrap/.test(log.main)),
      'no worker was recorded',
    )
    // ...and ts-jest loaded in exactly one process: the CLI's, in the service's thread.
    const loaded = loaders(cold, tsJestLoads)
    assert.equal(loaded.length, 1, JSON.stringify(loaded))
    assert.doesNotMatch(loaded[0]?.main ?? '', /bootstrap/, 'a worker loaded ts-jest')
    assert.deepEqual([...(loaded[0]?.roles ?? [])], ['service'])
    assert.deepEqual(
      loaders(cold, (url) => url.endsWith(TYPESCRIPT)).filter(({ main }) => /bootstrap/.test(main)),
      [],
      'a worker loaded typescript',
    )
    const warm = await recordedRun(dir, ['-w', '3'])
    assert.deepEqual(loaders(warm, tsJestLoads), [], 'the warm run loads ts-jest nowhere')
  })

  it('the control: a rule the service gives back to its workers is loaded by them, and the recorder sees it', async () => {
    // A transformer that writes the stack formatter is demoted: the workers run it themselves.
    const { dir } = project(
      () =>
        `module.exports = { process: (code) => { Error.prepareStackTrace = (e) => String(e); return { code } } }`,
    )
    const logs = await recordedRun(dir, ['-w', '3'])
    const transformerLoads = loaders(logs, (url) => url.endsWith('/transformer.cjs'))
    assert.ok(
      transformerLoads.some(({ main }) => /bootstrap/.test(main)),
      `no worker loaded it: ${JSON.stringify(transformerLoads)}`,
    )
  })
})
