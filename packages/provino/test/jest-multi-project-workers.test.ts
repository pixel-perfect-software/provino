// D300: at the realm tier one worker serves every project of its dialect. A multi-project
// `provino jest` starts at most `maxWorkers` processes, as Jest's one worker farm does, and the
// projects that share a worker each see only their own setup files, globals, test environment,
// `expect.extend` matchers, snapshot serializers and mock cleanup. A project whose environment
// fails to load fails only its own files.
import assert from 'node:assert/strict'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import type { Reporter } from '@provino/types'
import { describe, it } from 'provino'
import {
  linkDevDependencies,
  noting,
  notedPids,
  type Project,
  type ProjectFiles,
  spawnCli,
  trackedProjects,
} from './support.ts'

/**
 * `runJestCommand`, loaded by URL: the type-test project includes this directory but not the
 * package's source, and the command has no flag for a reporter object.
 */
const { runJestCommand } = (await import(
  new URL('../src/internal/jest-command.ts', import.meta.url).href
)) as {
  runJestCommand(
    args: readonly string[],
    io: {
      stdout: Writable
      stderr: Writable
      cwd: string
      reporters: readonly Reporter[]
    },
  ): Promise<number>
}

const makeProject = trackedProjects()

class Sink extends Writable {
  text = ''
  override _write(chunk: Buffer | string, _encoding: BufferEncoding, done: () => void): void {
    this.text += chunk.toString()
    done()
  }
}

/** A project of `files`, with `jest-environment-node` linked in (a custom environment extends it). */
async function projectOf(files: ProjectFiles): Promise<Project> {
  const project = await makeProject(files)
  linkDevDependencies(project.dir, ['jest-environment-node'])
  return project
}

describe('provino jest: several projects at the realm tier share their workers', () => {
  it('six projects of ten files at --maxWorkers=4 start at most four workers, one serving several projects', async () => {
    const names = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']
    const project = await projectOf((dir) =>
      Object.fromEntries(
        names.flatMap((name) =>
          Array.from({ length: 10 }, (_, index) => [
            `${name}/f${index + 1}.test.js`,
            noting(`${name} f${index + 1}`, join(dir, `${name}.pids`)),
          ]),
        ),
      ),
    )
    const root = project.dir
    const config = join(root, 'jest.config.json')
    await writeJson(config, {
      projects: names.map((name) => ({
        displayName: name,
        rootDir: join(root, name),
        testMatch: ['<rootDir>/*.test.js'],
      })),
    })
    const ended = await spawnCli(['jest', `--config=${config}`, '--ci', '--maxWorkers=4'], {
      cwd: root,
    })
    assert.equal(ended.code, 0, ended.stderr)
    const pidsOf = new Map<string, readonly number[]>()
    for (const name of names) pidsOf.set(name, await notedPids(join(root, `${name}.pids`)))
    assert.equal([...pidsOf.values()].flat().length, 60)
    const pids = new Set([...pidsOf.values()].flat())
    assert.ok(pids.size <= 4, `${pids.size} worker processes ran the files`)
    assert.ok(
      [...pids].some((pid) => names.filter((name) => pidsOf.get(name)?.includes(pid)).length >= 2),
      'a worker served more than one project',
    )
  })
})

/** Writes `value` as JSON to `path`. */
async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, JSON.stringify(value))
}

/** What each project's files must see, and nothing of the other's. */
const OWN = {
  a: { setup: 'a', value: 'a', env: null, extended: 'function', callsLeft: 0 },
  b: { setup: null, value: null, env: 'b', extended: 'undefined', callsLeft: 1 },
} as const

/**
 * Two projects whose files check what they see against `OWN`: a's own setup file, `globals`, an
 * `expect.extend` matcher from its `setupFilesAfterEnv`, a snapshot serializer and `clearMocks`;
 * b on a custom environment (one that throws as it is built, with `throwing`).
 */
async function twoProjects(options: { readonly throwing?: boolean } = {}): Promise<string> {
  const probe = (project: 'a' | 'b'): string =>
    [
      'const called = jest.fn()',
      "test('calls the mock', () => { called() })",
      "test('sees only its own project', () => {",
      "  expect({ mark: 'serialized' }).toMatchSnapshot()",
      '  expect({',
      '    setup: globalThis.fromSetup ?? null,',
      "    value: typeof projectValue === 'undefined' ? null : projectValue,",
      '    env: globalThis.envMark ?? null,',
      "    extended: typeof expect('x').toBeFromA,",
      '    callsLeft: called.mock.calls.length,',
      `  }).toEqual(${JSON.stringify(OWN[project])})`,
      '})',
      '',
    ].join('\n')
  const project = await projectOf({
    'a/setup.js': "globalThis.fromSetup = 'a'\n",
    'a/after-env.js':
      "expect.extend({ toBeFromA: (received) => ({ pass: received === 'a', message: () => 'not a' }) })\n",
    'a/serializer.js':
      "module.exports = { test: (value) => value && value.mark === 'serialized', serialize: () => 'from a' }\n",
    'a/a1.test.js': probe('a'),
    'a/a2.test.js': probe('a'),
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
    'b/b1.test.js': probe('b'),
    'b/b2.test.js': probe('b'),
  })
  const root = project.dir
  await writeJson(join(root, 'jest.config.json'), {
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
  })
  return root
}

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
  it('in band (-i): one worker runs both projects’ files', async () => {
    const root = await twoProjects()
    const workers: { project: string; workerId: number }[] = []
    const starts: Reporter = {
      name: 'starts',
      'file:start': (file, workerId) => {
        workers.push({ project: file.project, workerId })
      },
    }
    const stderr = new Sink()
    const code = await runJestCommand(
      [`--config=${join(root, 'jest.config.json')}`, '--no-ci', '-i'],
      { stdout: new Sink(), stderr, cwd: root, reporters: [starts] },
    )
    assert.equal(code, 0, stderr.text)
    assert.deepEqual(new Set(workers.map((start) => start.project)), new Set(['a', 'b']))
    assert.equal(new Set(workers.map((start) => start.workerId)).size, 1, JSON.stringify(workers))
  })

  it('in band (-i): no project sees another’s setup, globals, environment, matchers, serializers or mock cleanup', async () => {
    const root = await twoProjects()
    const ended = await spawnCli(
      ['jest', `--config=${join(root, 'jest.config.json')}`, '--no-ci', '-i'],
      { cwd: root },
    )
    assert.equal(ended.code, 0, ended.stderr)
    assert.match(ended.stderr, /Tests: {7}8 passed, 8 total/)
    await assertOwnSnapshots(root)
  })

  it('a Jest-dialect provino.config on one forked worker: every project its own setup files', async () => {
    const file = (project: 'a' | 'b', pids: string): string =>
      noting(`${project} sees its own setup`, pids, [
        `  expect(globalThis.fromSetup ?? null).toBe(${project === 'a' ? "'a'" : 'null'})`,
      ])
    const project = await makeProject(
      (dir) => ({
        'a/setup.js': "globalThis.fromSetup = 'a'\n",
        'a/a1.test.js': file('a', join(dir, 'pids')),
        'a/a2.test.js': file('a', join(dir, 'pids')),
        'b/b1.test.js': file('b', join(dir, 'pids')),
        'b/b2.test.js': file('b', join(dir, 'pids')),
      }),
      `export default { projects: [
        { name: 'a', dialect: 'jest', root: 'a', include: ['*.test.js'], setupFiles: ['./setup.js'] },
        { name: 'b', dialect: 'jest', root: 'b', include: ['*.test.js'] },
      ] }\n`,
    )
    const ended = await spawnCli(
      ['run', '--config', project.config, '--pool', 'forks', '--maxWorkers', '1'],
      { cwd: project.dir },
    )
    assert.equal(ended.code, 0, ended.stderr)
    const pids = await notedPids(project.path('pids'))
    assert.equal(pids.length, 4)
    assert.equal(new Set(pids).size, 1, 'one worker served both')
  })

  it("a failed boot fails only its project's files: b's environment can't be built", async () => {
    const root = await twoProjects({ throwing: true })
    const ended = await spawnCli(
      ['jest', `--config=${join(root, 'jest.config.json')}`, '--no-ci', '-i'],
      { cwd: root },
    )
    assert.equal(ended.code, 1, ended.stderr)
    assert.match(ended.stderr, /b cannot build its environment/)
    assert.match(ended.stderr, /FAIL b\/b1\.test\.js|FAIL .*b1\.test\.js/)
    assert.match(ended.stderr, /PASS .*a1\.test\.js/)
    assert.match(ended.stderr, /Test Suites: 2 failed, 2 passed, 4 total/)
  })
})
