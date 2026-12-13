// D300: at the realm tier one worker serves every project of its dialect. A multi-project
// `provino jest` starts at most `maxWorkers` processes, as Jest's one worker farm does, and the
// projects that share a worker each see only their own setup files, globals, test environment,
// `expect.extend` matchers, snapshot serializers and mock cleanup. A project whose environment
// fails to load fails only its own files.
import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, it } from 'provino'
import { spawnCli } from './support.ts'

const require = createRequire(
  fileURLToPath(new URL('../../dialect-jest/package.json', import.meta.url)),
)

const made: string[] = []
afterAll(async () => {
  await Promise.all(made.map((dir) => rm(dir, { recursive: true, force: true })))
})

/** A temp directory holding `files` (paths relative to it), with `jest-environment-node` linked in. */
async function tree(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'provino-multi-project-')))
  made.push(root)
  const all = { 'package.json': '{"type":"commonjs"}\n', ...files }
  for (const [name, text] of Object.entries(all)) {
    await mkdir(dirname(join(root, name)), { recursive: true })
    await writeFile(join(root, name), text)
  }
  // A custom environment below extends it, as it resolves from the project.
  await mkdir(join(root, 'node_modules'), { recursive: true })
  await symlink(
    dirname(require.resolve('jest-environment-node/package.json')),
    join(root, 'node_modules', 'jest-environment-node'),
  )
  return root
}

/** The lines the test files appended to `log`, parsed. */
async function logged(log: string): Promise<Record<string, unknown>[]> {
  const text = await readFile(log, 'utf8').catch(() => '')
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

/** A test file that notes its project and its process in `log`. */
function notingFile(project: string, log: string): string {
  return [
    "const { appendFileSync } = require('node:fs')",
    "test('notes its process', () => {",
    `  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ project: ${JSON.stringify(project)}, pid: process.pid }) + '\\n')`,
    '})',
    '',
  ].join('\n')
}

describe('provino jest: several projects at the realm tier share their workers', () => {
  it('six projects of ten files at --maxWorkers=4 start at most four workers, one serving several projects', async () => {
    const root = await tree({})
    const log = join(root, 'pids.jsonl')
    const names = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']
    for (const name of names) {
      for (let index = 1; index <= 10; index++) {
        await mkdir(join(root, name), { recursive: true })
        await writeFile(join(root, name, `f${index}.test.js`), notingFile(name, log))
      }
    }
    await writeFile(
      join(root, 'jest.config.json'),
      JSON.stringify({
        projects: names.map((name) => ({
          displayName: name,
          rootDir: join(root, name),
          testMatch: ['<rootDir>/*.test.js'],
        })),
      }),
    )
    const ended = await spawnCli(
      ['jest', `--config=${join(root, 'jest.config.json')}`, '--ci', '--maxWorkers=4'],
      { cwd: root },
    )
    assert.equal(ended.code, 0, ended.stderr)
    const lines = await logged(log)
    assert.equal(lines.length, 60)
    const byPid = Map.groupBy(lines, (line) => line.pid)
    assert.ok(byPid.size <= 4, `${byPid.size} worker processes ran the files`)
    assert.ok(
      [...byPid.values()].some((files) => new Set(files.map((line) => line.project)).size >= 2),
      'a worker served more than one project',
    )
  })
})

/**
 * Two projects whose files record what they see: a's own setup file, `globals`, an
 * `expect.extend` matcher from its `setupFilesAfterEnv`, a snapshot serializer and `clearMocks`;
 * b on a custom environment (one that throws as it is built, with `throwing`).
 */
async function twoProjects(options: { readonly throwing?: boolean } = {}): Promise<{
  readonly root: string
  readonly log: string
}> {
  const probe = (project: string, log: string): string =>
    [
      "const { appendFileSync } = require('node:fs')",
      'const called = jest.fn()',
      "test('calls the mock', () => { called() })",
      "test('records what it sees', () => {",
      "  expect({ mark: 'serialized' }).toMatchSnapshot()",
      '  const seen = {',
      `    project: ${JSON.stringify(project)},`,
      '    pid: process.pid,',
      '    setup: globalThis.fromSetup ?? null,',
      "    value: typeof projectValue === 'undefined' ? null : projectValue,",
      '    env: globalThis.envMark ?? null,',
      "    extended: typeof expect('x').toBeFromA,",
      '    callsLeft: called.mock.calls.length,',
      '  }',
      `  appendFileSync(${JSON.stringify(log)}, JSON.stringify(seen) + '\\n')`,
      '})',
      '',
    ].join('\n')
  const root = await tree({})
  const log = join(root, 'seen.jsonl')
  const files: Record<string, string> = {
    'a/setup.js': "globalThis.fromSetup = 'a'\n",
    'a/after-env.js':
      "expect.extend({ toBeFromA: (received) => ({ pass: received === 'a', message: () => 'not a' }) })\n",
    'a/serializer.js':
      "module.exports = { test: (value) => value && value.mark === 'serialized', serialize: () => 'from a' }\n",
    'a/a1.test.js': probe('a', log),
    'a/a2.test.js': probe('a', log),
    'b/env.js': [
      "const { TestEnvironment } = require('jest-environment-node')",
      'module.exports = class extends TestEnvironment {',
      '  constructor(config, context) {',
      '    super(config, context)',
      ...(options.throwing === true
        ? ["    throw new Error('b cannot build its environment')"]
        : []),
      "    this.global.envMark = 'b'",
      '  }',
      '}',
      '',
    ].join('\n'),
    'b/b1.test.js': probe('b', log),
    'b/b2.test.js': probe('b', log),
  }
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true })
    await writeFile(join(root, name), text)
  }
  await writeFile(
    join(root, 'jest.config.json'),
    JSON.stringify({
      projects: [
        {
          displayName: 'a',
          rootDir: join(root, 'a'),
          testMatch: ['<rootDir>/*.test.js'],
          setupFiles: ['<rootDir>/setup.js'],
          setupFilesAfterEnv: ['<rootDir>/after-env.js'],
          snapshotSerializers: ['<rootDir>/serializer.js'],
          globals: { projectValue: 'a' },
          clearMocks: true,
        },
        {
          displayName: 'b',
          rootDir: join(root, 'b'),
          testMatch: ['<rootDir>/*.test.js'],
          testEnvironment: '<rootDir>/env.js',
        },
      ],
    }),
  )
  return { root, log }
}

/** What each project's files must have seen, and nothing of the other's. */
const OWN = {
  a: { setup: 'a', value: 'a', env: null, extended: 'function', callsLeft: 0 },
  b: { setup: null, value: null, env: 'b', extended: 'undefined', callsLeft: 1 },
} as const

/** The `.snap` file of each project's files, each with its own serializer's output. */
async function assertOwnSnapshots(root: string): Promise<void> {
  for (const [project, expected] of [
    ['a', 'from a'],
    ['b', '"mark": "serialized"'],
  ] as const) {
    const dir = join(root, project, '__snapshots__')
    const snaps = await readdir(dir)
    assert.equal(snaps.length, 2, `${project}: ${snaps}`)
    for (const snap of snaps) {
      const text = await readFile(join(dir, snap), 'utf8')
      assert.ok(text.includes(expected), `${project}/${snap}: ${text}`)
      if (project === 'b') assert.ok(!text.includes('from a'), `${project}/${snap}: ${text}`)
    }
  }
}

describe('provino jest: projects that share a worker each see only their own', () => {
  it('in band (-i): one worker, every project its own setup, globals, environment, matchers, serializers and mock cleanup', async () => {
    const { root, log } = await twoProjects()
    const ended = await spawnCli(
      ['jest', `--config=${join(root, 'jest.config.json')}`, '--no-ci', '-i'],
      { cwd: root },
    )
    assert.equal(ended.code, 0, ended.stderr)
    const lines = await logged(log)
    assert.equal(lines.length, 4)
    assert.equal(new Set(lines.map((line) => line.pid)).size, 1)
    for (const { project, pid: _pid, ...seen } of lines) {
      assert.deepEqual(seen, OWN[project as 'a' | 'b'], `project ${String(project)}`)
    }
    await assertOwnSnapshots(root)
  })

  it('a Jest-dialect provino.config on one forked worker: every project its own setup files', async () => {
    const root = await tree({
      'provino.config.mjs': `export default { projects: [
        { name: 'a', dialect: 'jest', root: 'a', include: ['*.test.js'], setupFiles: ['./setup.js'] },
        { name: 'b', dialect: 'jest', root: 'b', include: ['*.test.js'] },
      ] }\n`,
      'a/setup.js': "globalThis.fromSetup = 'a'\n",
    })
    const log = join(root, 'seen.jsonl')
    const file = (project: string): string =>
      [
        "const { appendFileSync } = require('node:fs')",
        "test('records', () => {",
        `  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ project: ${JSON.stringify(project)}, pid: process.pid, setup: globalThis.fromSetup ?? null }) + '\\n')`,
        '})',
        '',
      ].join('\n')
    for (const [name, project] of [
      ['a/a1.test.js', 'a'],
      ['a/a2.test.js', 'a'],
      ['b/b1.test.js', 'b'],
      ['b/b2.test.js', 'b'],
    ] as const) {
      await mkdir(dirname(join(root, name)), { recursive: true })
      await writeFile(join(root, name), file(project))
    }
    const ended = await spawnCli(
      ['run', '--config', join(root, 'provino.config.mjs'), '--pool', 'forks', '--maxWorkers', '1'],
      { cwd: root },
    )
    assert.equal(ended.code, 0, ended.stderr)
    const lines = await logged(log)
    assert.equal(lines.length, 4)
    assert.equal(new Set(lines.map((line) => line.pid)).size, 1, 'one worker served both')
    for (const line of lines) {
      assert.equal(line.setup, line.project === 'a' ? 'a' : null, JSON.stringify(line))
    }
  })

  it("a project whose environment can't be built fails only its own files", async () => {
    const { root, log } = await twoProjects({ throwing: true })
    const ended = await spawnCli(
      ['jest', `--config=${join(root, 'jest.config.json')}`, '--no-ci', '-i'],
      { cwd: root },
    )
    assert.equal(ended.code, 1, ended.stderr)
    assert.match(ended.stderr, /b cannot build its environment/)
    const lines = await logged(log)
    assert.deepEqual(
      lines.map((line) => line.project),
      ['a', 'a'],
    )
    assert.match(ended.stderr, /Test Suites: 2 failed, 2 passed, 4 total/)
  })
})
