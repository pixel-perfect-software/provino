// `runProjects` (D29): several projects through one pool, over real forked workers.
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ResolvedProject } from '@provino/config'
import { fileIdOf, OrchestratorError, runProjects } from '@provino/orchestrator'
import { createReporterBus, normalizedJsonReporter } from '@provino/reporters'
import type { Dialect, Reporter } from '@provino/types'
import { afterAll, describe, it } from 'provino'
import {
  assertWorkersGone,
  Collect,
  fixture,
  PID_RECORDING_ENTRY,
  runtimeProject,
  takeWorkerPids,
  trackedProjects,
} from './support.ts'

const makeProject = trackedProjects(afterAll)

const passing = (label: string): string =>
  [
    `// ${label}`,
    "describe('suite', () => {",
    "  test('first', () => { expect(1).toBe(1) })",
    '})',
  ].join('\n')

interface Seen {
  readonly queued: { project: string; path: string; fileId: string }[]
  readonly started: { project: string; path: string; workerId: number }[]
  readonly ended: { project: string; path: string; state: string }[]
  readonly runStarts: { projects: readonly string[]; files: number }[]
  readonly runEnds: string[]
}

function recorder(): { reporter: Reporter; seen: Seen } {
  const seen: Seen = { queued: [], started: [], ended: [], runStarts: [], runEnds: [] }
  const reporter: Reporter = {
    name: 'recorder',
    'run:start': (info, files) => {
      seen.runStarts.push({ projects: info.projects, files: files.length })
    },
    'file:queued': (file) => {
      seen.queued.push({ project: file.project, path: file.path, fileId: file.fileId })
    },
    'file:start': (file, workerId) => {
      seen.started.push({ project: file.project, path: file.path, workerId })
    },
    'file:end': (result) => {
      seen.ended.push({
        project: result.file.project,
        path: result.file.path,
        state: result.state,
      })
    },
    'run:end': (summary) => {
      seen.runEnds.push(summary.reason)
    },
  }
  return { reporter, seen }
}

describe('runProjects over forks', () => {
  it('runs two projects in one pool: one run, projects queued in order, a worker per project', async () => {
    const a = await makeProject({
      'a1.test.js': passing('a1'),
      'a2.test.js': passing('a2'),
      'same.test.js': passing('a'),
    })
    const b = await makeProject({
      'b1.test.js': passing('b1'),
      'same.test.js': passing('b'),
    })
    const { reporter, seen } = recorder()
    const summary = await runProjects(
      [runtimeProject(a.dir, { name: 'alpha' }), runtimeProject(b.dir, { name: 'beta' })],
      {
        bus: createReporterBus([reporter]),
        cache: false,
        stderr: new Collect(),
        pool: { kind: 'forks', maxWorkers: 3 },
      },
    )

    assert.equal(summary.reason, 'passed')
    assert.equal(summary.files.length, 5)
    assert.ok(summary.files.every((file) => file.state === 'pass'))
    // Each file knows its project's place in the config, even when two projects share a name.
    assert.deepEqual(
      summary.files.map((file) => [file.file.project, file.file.projectIndex]),
      [
        ['alpha', 0],
        ['alpha', 0],
        ['alpha', 0],
        ['beta', 1],
        ['beta', 1],
      ],
    )
    assert.ok(
      summary.files.every((file) => !('snapshot' in file)),
      'a runner that kept no snapshot state reports none',
    )
    // One run for every project.
    assert.deepEqual(seen.runStarts, [{ projects: ['alpha', 'beta'], files: 5 }])
    assert.deepEqual(seen.runEnds, ['passed'])
    // The first project's files, then the second's; the project is on every file.
    assert.deepEqual(
      seen.queued.map((file) => file.project),
      ['alpha', 'alpha', 'alpha', 'beta', 'beta'],
    )
    // A file name two projects share is two files, with ids of their own.
    const same = seen.queued.filter((file) => file.path === 'same.test.js')
    assert.equal(same.length, 2)
    assert.notEqual(same[0]?.fileId, same[1]?.fileId)
    assert.equal(same[0]?.fileId, fileIdOf('alpha', 'same.test.js'))
    assert.equal(same[1]?.fileId, fileIdOf('beta', 'same.test.js'))
    // Every file started and ended once, and a worker only ever ran one project's files.
    assert.equal(seen.started.length, 5)
    assert.equal(seen.ended.length, 5)
    const projectOfWorker = new Map<number, string>()
    for (const start of seen.started) {
      const known = projectOfWorker.get(start.workerId)
      assert.ok(
        known === undefined || known === start.project,
        `worker ${start.workerId} ran ${known} and ${start.project}`,
      )
      projectOfWorker.set(start.workerId, start.project)
    }
    // The cap is for the run, not for each project.
    assert.ok(projectOfWorker.size <= 3 + 2, 'workers started')
    assert.deepEqual([...new Set(projectOfWorker.values())].sort(), ['alpha', 'beta'])
  })

  it('a failing file in one project fails the run, and its project name is on the result', async () => {
    const a = await makeProject({ 'ok.test.js': passing('ok') })
    const b = await makeProject({
      'bad.test.js': "test('fails', () => { expect(1).toBe(2) })",
    })
    const { reporter, seen } = recorder()
    const summary = await runProjects(
      [runtimeProject(a.dir, { name: 'alpha' }), runtimeProject(b.dir, { name: 'beta' })],
      {
        bus: createReporterBus([reporter]),
        cache: false,
        stderr: new Collect(),
        pool: { kind: 'forks', maxWorkers: 2 },
      },
    )
    assert.equal(summary.reason, 'failed')
    assert.deepEqual(seen.ended.map((file) => `${file.project}:${file.state}`).sort(), [
      'alpha:pass',
      'beta:fail',
    ])
  })

  it('two projects with the same name still get workers of their own', async () => {
    const a = await makeProject({ 'x.test.js': passing('a') })
    const b = await makeProject({ 'x.test.js': passing('b') })
    const { reporter, seen } = recorder()
    const summary = await runProjects(
      [runtimeProject(a.dir, { name: '' }), runtimeProject(b.dir, { name: '' })],
      {
        bus: createReporterBus([reporter]),
        cache: false,
        stderr: new Collect(),
        pool: { kind: 'forks', maxWorkers: 1 },
      },
    )
    assert.equal(summary.reason, 'passed')
    assert.equal(summary.files.length, 2)
    const [first, second] = seen.queued
    assert.notEqual(first?.fileId, second?.fileId)
  })

  it('identical discovery and name, different config: each project runs its own', async () => {
    // Same root, same globs, no name: only `setupFiles` tells them apart. Each file must run under
    // the project that discovered it, not under the last project with that identity.
    const dir = await makeProject({
      'setup-a.js': "globalThis.__which = 'a'",
      'probe.test.js': [
        "const { appendFileSync } = require('node:fs')",
        "const { join } = require('node:path')",
        "test('probe', () => {",
        "  appendFileSync(join(__dirname, 'seen.txt'), (globalThis.__which ?? 'none') + '\\n')",
        '})',
      ].join('\n'),
    })
    const plain = runtimeProject(dir.dir, { name: '' })
    const withSetup: ResolvedProject = {
      ...plain,
      config: { ...plain.config, setupFiles: [join(dir.dir, 'setup-a.js')] },
    }
    const { reporter, seen } = recorder()
    const summary = await runProjects([plain, withSetup], {
      bus: createReporterBus([reporter]),
      cache: false,
      stderr: new Collect(),
      pool: { kind: 'forks', maxWorkers: 2 },
    })
    assert.equal(summary.reason, 'passed')
    assert.equal(summary.files.length, 2)
    assert.notEqual(seen.queued[0]?.fileId, seen.queued[1]?.fileId)
    const lines = readFileSync(join(dir.dir, 'seen.txt'), 'utf8').trim().split('\n').sort()
    assert.deepEqual(lines, ['a', 'none'])
  })

  it('normalized-json keeps one entry per project when two projects run the same file', async () => {
    const dir = await makeProject({ 'same.test.js': passing('same') })
    const first = runtimeProject(dir.dir, { name: 'one' })
    const second = runtimeProject(dir.dir, { name: 'two' })
    let text = ''
    const summary = await runProjects([first, second], {
      bus: createReporterBus([
        normalizedJsonReporter({
          stream: {
            write: (chunk: string) => {
              text += chunk
            },
          },
          suite: 's',
          runner: 'provino:test',
          runnerVersion: '0',
        }),
      ]),
      cache: false,
      stderr: new Collect(),
      pool: { kind: 'forks', maxWorkers: 2 },
    })
    assert.equal(summary.reason, 'passed')
    const run = JSON.parse(text) as {
      files: { file: string; tests: { id: { file: string } }[] }[]
    }
    assert.equal(run.files.length, 2)
    assert.equal(new Set(run.files.map((file) => file.file)).size, 2)
    const ids = run.files.flatMap((file) => file.tests.map((test) => JSON.stringify(test.id)))
    assert.equal(new Set(ids).size, ids.length)
  })

  it('every worker of a run shares one seed when the config gives none', async () => {
    const probe = (name: string): string =>
      [
        "const { appendFileSync } = require('node:fs')",
        "const { join } = require('node:path')",
        `test('${name}', () => {`,
        "  appendFileSync(join(__dirname, 'seeds.txt'), globalThis.getSeed() + '\\n')",
        '})',
      ].join('\n')
    const dir = await makeProject(
      Object.fromEntries(['a', 'b', 'c', 'd'].map((n) => [`${n}.test.js`, probe(n)])),
    )
    const summary = await runProjects([runtimeProject(dir.dir, { name: 'seeded' })], {
      cache: false,
      stderr: new Collect(),
      bus: createReporterBus([]),
      pool: { kind: 'forks', maxWorkers: 4 },
    })
    assert.equal(summary.reason, 'passed')
    const seeds = readFileSync(join(dir.dir, 'seeds.txt'), 'utf8').trim().split('\n')
    assert.equal(seeds.length, 4)
    assert.equal(new Set(seeds).size, 1, `one seed for the run: ${seeds.join(', ')}`)
  })

  it('no project is ORCH_NO_PROJECTS, before the bus hears of anything', async () => {
    const { reporter, seen } = recorder()
    await assert.rejects(
      runProjects([], { bus: createReporterBus([reporter]), cache: false }),
      (error: unknown) => error instanceof OrchestratorError && error.code === 'ORCH_NO_PROJECTS',
    )
    assert.deepEqual(seen.runStarts, [])
  })

  it('projects that find no file are a run with no files', async () => {
    const a = await makeProject({ 'readme.md': '' })
    const b = await makeProject({ 'notes.txt': '' })
    const { reporter, seen } = recorder()
    const summary = await runProjects(
      [runtimeProject(a.dir, { name: 'a' }), runtimeProject(b.dir, { name: 'b' })],
      {
        bus: createReporterBus([reporter]),
        cache: false,
        stderr: new Collect(),
        pool: { kind: 'forks', maxWorkers: 2 },
      },
    )
    assert.deepEqual(summary.files, [])
    assert.deepEqual(seen.runStarts, [{ projects: ['a', 'b'], files: 0 }])
  })
})

/** A project at the `realm` tier over `dir`: each file runs in a vm context of its own. */
function realmProject(dir: string, name: string): ResolvedProject {
  const base = runtimeProject(dir, { name })
  return {
    ...base,
    isolation: 'realm',
    config: {
      ...base.config,
      environment: {
        module: fixture('runtime-env.ts').href,
        export: 'contextEnvironment',
        options: {},
      },
    },
  }
}

describe('runProjects at the realm tier over forks', () => {
  it("serves three projects' files from at most two workers, queued in one order", async () => {
    // Each file a size of its own, so the sequencer's order (no history: the largest first) runs
    // across the projects.
    const offsets = { a: 0, b: 13, c: 27 } as const
    const made = await Promise.all(
      (['a', 'b', 'c'] as const).map(async (name) => {
        const files = Object.fromEntries(
          [1, 2, 3, 4].map((index) => [
            `${name}${index}.test.js`,
            `${passing(`${name}${index}`)}\n// ${'x'.repeat(index * 40 + offsets[name])}\n`,
          ]),
        )
        return [name, await makeProject(files)] as const
      }),
    )
    const dirs = new Map(made.map(([name, project]) => [name as string, project.dir]))
    const { reporter, seen } = recorder()
    const summary = await runProjects(
      made.map(([name, project]) => realmProject(project.dir, name)),
      {
        bus: createReporterBus([reporter]),
        cache: false,
        stderr: new Collect(),
        entry: PID_RECORDING_ENTRY,
        pool: { kind: 'forks', maxWorkers: 2 },
      },
    )
    const pids = await takeWorkerPids()
    assert.equal(summary.reason, 'passed')
    assert.equal(summary.files.length, 12)
    assert.ok(pids.length <= 2, `${pids.length} workers started`)
    assertWorkersGone(pids)
    // At least one worker served two projects.
    const projectsOf = new Map<number, Set<string>>()
    for (const start of seen.started) {
      const projects = projectsOf.get(start.workerId) ?? new Set()
      projects.add(start.project)
      projectsOf.set(start.workerId, projects)
    }
    assert.ok([...projectsOf.values()].some((projects) => projects.size >= 2))
    // One order over every project's files: the largest first.
    const sizes = seen.queued.map(
      (file) => statSync(join(dirs.get(file.project) ?? '', file.path)).size,
    )
    assert.deepEqual(
      sizes,
      sizes.toSorted((x, y) => y - x),
    )
    assert.notDeepEqual(
      seen.queued.map((file) => file.project),
      ['a', 'a', 'a', 'a', 'b', 'b', 'b', 'b', 'c', 'c', 'c', 'c'],
    )
  })

  it('queues a project that collects V8 coverage in a block of its own, so the others keep sharing one worker', async () => {
    // Sizes that interleave the three projects in the sequencer's order (the largest first).
    const offsets = { a: 0, b: 13, v: 27 } as const
    const made = await Promise.all(
      (['a', 'b', 'v'] as const).map(async (name) => {
        const files = Object.fromEntries(
          [1, 2, 3].map((index) => [
            `${name}${index}.test.js`,
            `${passing(`${name}${index}`)}\n// ${'x'.repeat(index * 40 + offsets[name])}\n`,
          ]),
        )
        return [name, await makeProject(files)] as const
      }),
    )
    const projects = made.map(([name, project]) => {
      const base = realmProject(project.dir, name)
      if (name !== 'v') return base
      // One profiler per process: this project's workers are its own.
      return {
        ...base,
        config: {
          ...base.config,
          coverage: {
            provider: 'v8' as const,
            globalRoot: project.dir,
            projectRoot: project.dir,
            include: [],
            includeRoot: true,
            force: [],
            testFiles: ['**/*.test.js'],
            testRegex: [],
            testIgnorePatterns: [],
            excludePatterns: ['/node_modules/'],
            excludePaths: [],
          },
        },
      }
    })
    const { reporter, seen } = recorder()
    const summary = await runProjects(projects, {
      bus: createReporterBus([reporter]),
      cache: false,
      stderr: new Collect(),
      pool: { kind: 'forks', maxWorkers: 1 },
    })
    assert.equal(summary.reason, 'passed')
    const order = seen.queued.map((file) => file.project)
    const first = order.indexOf('v')
    assert.deepEqual(order.slice(first, first + 3), ['v', 'v', 'v'], order.join(' '))
    // The other two still share: one worker for them, one for v, never a worker per switch.
    assert.equal(new Set(seen.started.map((start) => start.workerId)).size, 2)
  })

  it('never puts a project of a dialect in a worker of a project of none, and shares one among projects of the same dialect', async () => {
    const dialect: Dialect = { name: 'other', version: '1', policy: {} }
    const made = await Promise.all(
      (['n', 'd1', 'd2'] as const).map(async (name) => {
        const project = await makeProject({
          [`${name}a.test.js`]: passing(`${name}a`),
          [`${name}b.test.js`]: passing(`${name}b`),
        })
        const base = realmProject(project.dir, name)
        return name === 'n' ? base : { ...base, dialect }
      }),
    )
    const { reporter, seen } = recorder()
    const summary = await runProjects(made, {
      bus: createReporterBus([reporter]),
      cache: false,
      stderr: new Collect(),
      pool: { kind: 'inline', maxWorkers: 1 },
    })
    assert.equal(summary.reason, 'passed')
    const projectsOf = new Map<number, Set<string>>()
    for (const start of seen.started) {
      const served = projectsOf.get(start.workerId) ?? new Set()
      served.add(start.project)
      projectsOf.set(start.workerId, served)
    }
    for (const served of projectsOf.values()) {
      assert.ok(!served.has('n') || served.size === 1, [...served].join(' '))
    }
    assert.ok([...projectsOf.values()].some((served) => served.has('d1') && served.has('d2')))
  })

  it("fails a file whose project can't be sent to a worker serving another, with ORCH_BAD_INIT naming no worker", async () => {
    // a's file is the larger, so it runs first and the worker starts with a.
    const a = await makeProject({ 'a1.test.js': `${passing('a1')}\n// ${'x'.repeat(200)}\n` })
    const b = await makeProject({ 'b1.test.js': passing('b1') })
    const bProject = realmProject(b.dir, 'b')
    // A value the link can't write: b can't cross to the worker that a started.
    const unclonable = {
      ...bProject,
      config: Object.assign({}, bProject.config, { hook: () => {} }),
    }
    const { reporter, seen } = recorder()
    const summary = await runProjects([realmProject(a.dir, 'a'), unclonable], {
      bus: createReporterBus([reporter]),
      cache: false,
      stderr: new Collect(),
      pool: { kind: 'inline', maxWorkers: 1 },
    })
    assert.equal(summary.reason, 'failed')
    const byProject = new Map(summary.files.map((file) => [file.file.project, file]))
    assert.equal(byProject.get('a')?.state, 'pass')
    const failed = byProject.get('b')
    assert.equal(failed?.state, 'fail')
    const [error] = failed?.errors ?? []
    assert.equal(error?.code, 'ORCH_BAD_INIT')
    assert.doesNotMatch(error?.message ?? '', /worker \d/)
    assert.deepEqual(new Set(seen.started.map((start) => start.workerId)).size, 1)
  })

  it('still gives each project below the realm tier workers of its own', async () => {
    const a = await makeProject({ 'a1.test.js': passing('a1'), 'a2.test.js': passing('a2') })
    const b = await makeProject({ 'b1.test.js': passing('b1'), 'b2.test.js': passing('b2') })
    const { reporter, seen } = recorder()
    const summary = await runProjects(
      [runtimeProject(a.dir, { name: 'alpha' }), runtimeProject(b.dir, { name: 'beta' })],
      {
        bus: createReporterBus([reporter]),
        cache: false,
        stderr: new Collect(),
        pool: { kind: 'forks', maxWorkers: 2 },
      },
    )
    assert.equal(summary.reason, 'passed')
    // Project by project, in the config's order.
    assert.deepEqual(
      seen.queued.map((file) => file.project),
      ['alpha', 'alpha', 'beta', 'beta'],
    )
    const projectOfWorker = new Map<number, string>()
    for (const start of seen.started) {
      const known = projectOfWorker.get(start.workerId)
      assert.ok(known === undefined || known === start.project, `worker ${start.workerId}`)
      projectOfWorker.set(start.workerId, start.project)
    }
  })
})
