import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseJestCli } from '@provino/dialect-jest/internal/node'
import { expect, test } from 'provino'
import { candidateArgv } from './corpus/run.ts'
import { HarnessError } from './errors.ts'
import { runSubject, subjectArgs } from './run-subject.ts'
import { sidecarReporterPath } from './sidecar.ts'

const FILES = { raw: '/out/jest.raw.json', sidecar: '/out/jest.console.jsonl' }
const RECORDED = path.join(import.meta.dirname, '..', 'sample', '__recorded__')
const RECORDED_CONSOLE = path.join(RECORDED, 'jest.console.jsonl')
const RECORDED_JEST = path.join(RECORDED, 'jest.raw.json')

/**
 * A directory holding a stand-in package `name` whose bin is `binSource`, written at test time so
 * no `.js` is committed (D13). The caller removes the directory.
 */
async function standIn(name: string, binSource: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'provino-run-subject-'))
  const pkg = path.join(dir, 'node_modules', name)
  await mkdir(pkg, { recursive: true })
  await writeFile(
    path.join(pkg, 'package.json'),
    JSON.stringify({ name, version: '0.0.0-stand-in', bin: { [name]: 'bin.cjs' } }),
  )
  await writeFile(path.join(pkg, 'bin.cjs'), binSource)
  return dir
}

test("provino-jest runs the bin's jest command and asks for Jest's own JSON document", () => {
  assert.deepEqual(subjectArgs('provino-jest', ['--ci', 'src/a.test.ts'], FILES), [
    'jest',
    '--ci',
    'src/a.test.ts',
    '--json',
    '--outputFile=/out/jest.raw.json',
    '--testLocationInResults',
    '--silent=false',
    '--verbose=false',
    '--reporters=default',
    `--reporters=${sidecarReporterPath('jest')}`,
  ])
})

test("Jest's flags go after the caller's, so --reporters can't take a test path", () => {
  assert.deepEqual(subjectArgs('jest', ['--ci', 'src/a.test.ts'], FILES), [
    '--ci',
    'src/a.test.ts',
    '--json',
    '--outputFile=/out/jest.raw.json',
    '--testLocationInResults',
    '--silent=false',
    '--verbose=false',
    '--reporters=default',
    `--reporters=${sidecarReporterPath('jest')}`,
  ])
})

test('both sides end with the same reporters plus the sidecar, and a subject --reporters stays before it', () => {
  const sidecar = sidecarReporterPath('jest')
  const reporters = (argv: readonly string[]) => {
    const [command, ...rest] = subjectArgs('provino-jest', candidateArgv({ argv }), FILES)
    expect(command).toBe('jest')
    return {
      reference: parseJestCli(subjectArgs('jest', argv, FILES)).argv.reporters,
      candidate: parseJestCli(rest).argv.reporters,
    }
  }
  const own = reporters(['--ci', 'src/a.test.ts', '--reporters=summary'])
  expect(own.reference).toEqual(['summary', 'default', sidecar])
  expect(own.candidate).toEqual(own.reference)
  // A reporter flag before a test path takes the path as a reporter (an array flag), on both sides.
  const swallowing = reporters(['--reporters=summary', 'src/a.test.ts'])
  expect(swallowing.candidate).toEqual(swallowing.reference)
  expect(String(swallowing.candidate).endsWith(sidecar)).toBe(true)
})

test('a single-file Jest subject is never verbose, so its console stays buffered for the sidecar', () => {
  // `@jest/core` turns verbose on for exactly one test file unless --verbose=false is given.
  const args = subjectArgs('jest', ['--ci', 'src/only.test.ts'], FILES)
  assert.ok(args.includes('--verbose=false'), args.join(' '))
  assert.ok(
    args.indexOf('--verbose=false') > args.indexOf('src/only.test.ts'),
    "after the caller's test path",
  )
})

test('Vitest gets its JSON reporter and the sidecar by path', () => {
  assert.deepEqual(subjectArgs('vitest', ['run'], FILES), [
    'run',
    '--reporter=json',
    '--outputFile.json=/out/jest.raw.json',
    `--reporter=${sidecarReporterPath('vitest')}`,
  ])
})

test('Provino writes normalized-json itself and has no sidecar', () => {
  assert.deepEqual(subjectArgs('provino', ['run', '--config', 'p.ts'], FILES), [
    'run',
    '--config',
    'p.ts',
    '--reporter',
    'normalized-json',
    '--outputFile',
    '/out/jest.raw.json',
  ])
})

test('a provino-jest run keeps the console the sidecar reporter wrote, as a Jest run does', async () => {
  // A stand-in `provino` that writes Jest's JSON and, to the file named in PROVINO_SIDECAR_OUT,
  // the sidecar a reporter loaded by path would write.
  const dir = await standIn(
    'provino',
    [
      "const fs = require('node:fs')",
      "const out = process.argv.find((a) => a.startsWith('--outputFile=')).slice(13)",
      'const root = process.env.STAND_IN_ROOT',
      'const put = (from, to) =>',
      "  fs.writeFileSync(to, fs.readFileSync(from, 'utf8').replaceAll('/__root__', root))",
      'put(process.env.STAND_IN_JSON, out)',
      'if (process.env.PROVINO_SIDECAR_OUT) put(process.env.STAND_IN_SIDECAR, process.env.PROVINO_SIDECAR_OUT)',
      '',
    ].join('\n'),
  )
  try {
    const real = await realpath(dir)
    const result = await runSubject({
      runner: 'provino-jest',
      cwd: dir,
      rootDir: real,
      argv: [],
      env: {
        ...process.env,
        STAND_IN_JSON: RECORDED_JEST,
        STAND_IN_SIDECAR: RECORDED_CONSOLE,
        STAND_IN_ROOT: real,
      },
      suite: 's',
      outDir: path.join(dir, 'out'),
      timeoutMs: 30_000,
    })
    assert.equal(result.run.runner, 'provino:jest')
    assert.ok(result.sidecar !== undefined && result.sidecar.includes('normalization-inputs'))
    const file = result.run.files.find((f) => f.file === 'normalization-inputs.test.ts')
    assert.ok((file?.console?.length ?? 0) > 0, 'the file has console entries')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

/** The command `runSubject` would spawn for `runner` resolved from `from`: captured by `wrap`, never run. */
async function spawnedArgs(
  runner: 'provino' | 'provino-jest',
  from: string,
): Promise<readonly string[]> {
  let seen: readonly string[] = []
  const outDir = await mkdtemp(path.join(tmpdir(), 'provino-run-subject-out-'))
  try {
    await assert.rejects(
      runSubject({
        runner,
        cwd: outDir,
        rootDir: outDir,
        argv: [],
        env: process.env,
        suite: 's',
        outDir,
        from,
        timeoutMs: 30_000,
        wrap: (command, args) => {
          seen = args
          // Nothing runs: the run then wrote no JSON, which is the error awaited above.
          return { command, args: ['-e', ''] }
        },
      }),
      (error: unknown) => error instanceof HarnessError && error.code === 'HARNESS_RUNNER_FAILED',
    )
  } finally {
    await rm(outDir, { recursive: true, force: true })
  }
  return seen
}

test('an installed, built provino runs with no provino-source condition, so its frames are its dist', async () => {
  // A packed install: the bin is a built file under node_modules, as a user has it.
  const dir = await standIn('provino', '')
  try {
    const bin = path.join(dir, 'node_modules', 'provino', 'bin.cjs')
    for (const runner of ['provino-jest', 'provino'] as const) {
      const args = await spawnedArgs(runner, dir)
      expect(args.some((arg) => arg.startsWith('--conditions'))).toBe(false)
      expect(await realpath(args[0] ?? '')).toBe(await realpath(bin))
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("the workspace's provino, whose bin is TypeScript source, still runs under provino-source", async () => {
  const args = await spawnedArgs('provino-jest', import.meta.dirname)
  expect(args[0]).toBe('--conditions=provino-source')
  expect(args[1]).toMatch(/[/\\]packages[/\\]provino[/\\]src[/\\]cli\.ts$/)
  expect(args[2]).toBe('jest')
})

test("an earlier run's JSON in a reused outDir is not read as this run's", async () => {
  // A stand-in `jest` that exits 1 without writing anything, as a run that crashes before its
  // reporter does.
  const dir = await standIn('jest', 'process.exitCode = 1\n')
  try {
    const outDir = path.join(dir, 'out')
    await mkdir(outDir)
    // The leftovers of a run that did finish: a valid Jest JSON and an empty sidecar.
    await copyFile(RECORDED_JEST, path.join(outDir, 'jest.raw.json'))
    await writeFile(path.join(outDir, 'jest.console.jsonl'), '')
    await assert.rejects(
      runSubject({
        runner: 'jest',
        cwd: dir,
        rootDir: dir,
        argv: [],
        env: process.env,
        suite: 's',
        outDir,
        timeoutMs: 30_000,
      }),
      (error: unknown) =>
        error instanceof HarnessError &&
        error.code === 'HARNESS_RUNNER_FAILED' &&
        error.message.includes('wrote no JSON'),
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a runner that is not installed where it is resolved from is HARNESS_RUNNER_FAILED', async () => {
  await assert.rejects(
    runSubject({
      runner: 'jest',
      cwd: '/',
      rootDir: '/',
      argv: [],
      env: {},
      suite: 's',
      outDir: '/nonexistent-out',
      from: '/',
    }),
    (error: unknown) => error instanceof HarnessError && error.code === 'HARNESS_RUNNER_FAILED',
  )
})
