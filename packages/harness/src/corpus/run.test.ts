// T12.10's reference runs with a fake `runSubject` and fake `cp`: the clone, the prepare steps, what
// a run leaves on disk, the sidecar check and the listing of finished runs. No runner starts.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseJestCli } from '@provino/dialect-jest/internal/node'
import { test } from 'provino'
import { HarnessError } from '../errors.ts'
import { runProcess } from '../run-process.ts'
import type { SubjectOptions, SubjectResult } from '../run-subject.ts'
import { makeFile, makeRun, makeTest } from '../test-support.ts'
import { corepackCommand } from './corepack.ts'
import { DEFAULT_SUBJECT_TIMEOUT_MS } from './manifest.ts'
import { repoPaths, subjectTree } from './paths.ts'
import {
  candidateArgv,
  checkSidecar,
  cloneTree,
  cloneUnsupportedReason,
  hasRun,
  holdSubjectTree,
  listRuns,
  managerShim,
  parseShowConfig,
  readRunMeta,
  resolvePrepareCommand,
  runFile,
  runReference,
} from './run.ts'
import {
  type Call,
  CONTAINER_HOST,
  FAKE_COREPACK,
  fakeDeps,
  finished,
  makeRepo,
  makeSubject,
  SEATBELT_HOST,
  tempDir,
  writeTree,
} from './test-support.ts'
import { claimTree, parseTreeLock } from './tree-lock.ts'

// `/private/tmp` (a run's default short temp root) is not writable in every environment that runs
// these tests; the tests that look at the directory pass their own.
const SHORT_TMP_ROOT = tmpdir()
const NOW = () => new Date('2026-11-12T10:00:00Z')
const REAL = { run: runProcess, resolveCorepack: async () => '/fake/corepack' }

function hasCode(code: string) {
  return (error: unknown) => error instanceof HarnessError && error.code === code
}

/** A work directory whose repository has an installed tree. */
async function workWithTree(files: Record<string, string> = {}) {
  const repo = makeRepo()
  const work = await tempDir('run')
  const paths = repoPaths(work, repo)
  await writeTree(paths.src, { 'package.json': '{}', 'src/a.test.js': '', ...files })
  return { repo, work, paths }
}

function subjectResult(overrides: Partial<SubjectResult> = {}): SubjectResult {
  return {
    run: makeRun([
      makeFile('src/a.test.js', [
        makeTest('src/a.test.js', ['a']),
        makeTest('src/a.test.js', ['b'], { status: 'failed' }),
      ]),
    ]),
    runnerVersion: '30.5.2',
    exitCode: 1,
    rawPath: '/x/raw.json',
    raw: '{}',
    process: finished(1, '', '', { wallMs: 250 }),
    sidecar: '',
    ...overrides,
  }
}

/** The tools a clone is tried with, in the order `cloneTree` tries them. */
const toolOf = (call: Call) => (call.command === 'cp' ? `cp ${call.args[0]}` : call.command)

test('cloneTree clones the whole tree with one clonefile call through python3, and tries nothing else', async () => {
  const dir = await tempDir('clone')
  const deps = fakeDeps(() => finished(0))
  const result = await cloneTree(path.join(dir, 'src'), path.join(dir, 'out/one'), deps)
  assert.deepEqual(result, { method: 'clonefile' })
  assert.equal(deps.calls.length, 1)
  const [call] = deps.calls
  assert.equal(call?.command, '/usr/bin/python3')
  // An argv array, no shell: the paths are arguments, never part of the program text.
  assert.deepEqual(call?.args.slice(0, 1), ['-c'])
  assert.match(call?.args[1] ?? '', /clonefile/)
  assert.deepEqual(call?.args.slice(2), [path.join(dir, 'src'), path.join(dir, 'out/one')])
})

test('each way the python clone can fail falls back to cp -cR, then to a plain copy', async () => {
  const dir = await tempDir('clone-fallback')
  await writeTree(path.join(dir, 'src'), { 'a/b.txt': 'x' })
  const failures: [string, (call: Call) => Promise<never> | ReturnType<typeof finished>][] = [
    ['python3 is missing', () => Promise.reject(new Error('spawn /usr/bin/python3 ENOENT'))],
    ['not APFS (ENOTSUP, 45)', () => finished(45)],
    ['another volume (EXDEV, 18)', () => finished(18)],
    ['the destination exists (EEXIST, 17)', () => finished(17)],
    ['python3 fails some other way', () => finished(1, '', 'Traceback')],
  ]
  // `cp -cR` clones per file only on APFS. GNU cp (Linux CI) has no clone, so the real one would
  // fall through to the plain copy; a copy stands in for it here, since the order is under test.
  const clonePerFile = async (call: Call): Promise<ReturnType<typeof finished>> => {
    await cp(call.args[1] ?? assert.fail('no source'), call.args[2] ?? assert.fail('no dest'), {
      recursive: true,
    })
    return finished(0)
  }
  for (const [name, fail] of failures) {
    const out = path.join(dir, `out-${name.length}`)
    const deps = fakeDeps(
      (call: Call) =>
        call.command === '/usr/bin/python3'
          ? fail(call)
          : call.args[0] === '-cR'
            ? clonePerFile(call)
            : undefined,
      REAL,
    )
    const result = await cloneTree(path.join(dir, 'src'), out, deps)
    assert.equal(result.method, 'cp-c', name)
    assert.deepEqual(deps.calls.map(toolOf), ['/usr/bin/python3', 'cp -cR'], name)
    assert.equal(await readFile(path.join(out, 'a/b.txt'), 'utf8'), 'x', name)
  }
  // The clone fails too: every byte is copied, and the result says why.
  const out = path.join(dir, 'out-copy')
  const deps = fakeDeps(
    (call: Call) =>
      call.command === '/usr/bin/python3'
        ? finished(45)
        : call.args[0] === '-cR'
          ? finished(1, '', 'clonefile failed: Operation not supported')
          : undefined,
    REAL,
  )
  const copied = await cloneTree(path.join(dir, 'src'), out, deps)
  assert.equal(copied.method, 'copy')
  assert.match(copied.why ?? '', /cp -cR exited 1: clonefile failed: Operation not supported/)
  assert.deepEqual(deps.calls.map(toolOf), ['/usr/bin/python3', 'cp -cR', 'cp -R'])
  assert.equal(await readFile(path.join(out, 'a/b.txt'), 'utf8'), 'x')
})

/** Every file and directory under `dir`, with each file's text, by relative path. */
async function snapshotOf(dir: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {}
  const walk = async (current: string): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      const relative = path.relative(dir, full)
      if (entry.isDirectory()) {
        found[`${relative}/`] = ''
        await walk(full)
      } else if (entry.isSymbolicLink()) found[relative] = `-> ${await readlink(full)}`
      else found[relative] = await readFile(full, 'utf8')
    }
  }
  await walk(dir)
  return found
}

test('a real clone gives a tree equal to the source (skipped where this volume cannot clone)', async (t) => {
  const dir = await tempDir('clone-real')
  const src = path.join(dir, 'src')
  await writeTree(src, {
    'a/b.txt': 'x',
    'node_modules/p/index.js': 'module.exports = 1',
    'empty.txt': '',
  })
  await symlink('b.txt', path.join(src, 'a/link'))
  const result = await cloneTree(src, path.join(dir, 'out/tree'))
  if (result.method !== 'clonefile') {
    t.skip(
      `clonefile did not work here (${result.method}${result.why === undefined ? '' : `: ${result.why}`}); the tree was copied instead`,
    )
  }
  assert.deepEqual(await snapshotOf(path.join(dir, 'out/tree')), await snapshotOf(src))
})

test('cloneUnsupportedReason is undefined when a clone works and says why when only a full copy does', async () => {
  const work = await tempDir('clone-check')
  assert.equal(
    await cloneUnsupportedReason(
      work,
      fakeDeps(() => finished(0)),
    ),
    undefined,
  )
  const copyOnly = fakeDeps(
    (call: Call) =>
      call.command === 'cp' && call.args[0] === '-cR'
        ? finished(1, '', 'not supported')
        : call.command === 'cp'
          ? undefined
          : finished(45),
    REAL,
  )
  assert.match(
    (await cloneUnsupportedReason(work, copyOnly)) ?? '',
    /cp -cR exited 1: not supported/,
  )
  await assert.rejects(stat(path.join(work, '_clone-probe')), { code: 'ENOENT' })
})

test('cloneTree that cannot copy at all is HARNESS_CORPUS_RUN_FAILED', async () => {
  const dir = await tempDir('clone-fail')
  await assert.rejects(
    cloneTree(
      path.join(dir, 'src'),
      path.join(dir, 'out'),
      fakeDeps(() => finished(1, '', 'ENOSPC')),
    ),
    hasCode('HARNESS_CORPUS_RUN_FAILED'),
  )
})

test("a prepare command is found in the subject's .bin, then the root's, else by name; node is this node", () => {
  const tree = '/tree'
  const step = { command: 'gulp', args: [], cwd: 'packages/a' }
  const present =
    (...files: string[]) =>
    (file: string) =>
      files.includes(file)
  assert.equal(
    resolvePrepareCommand(
      step,
      tree,
      present('/tree/packages/a/node_modules/.bin/gulp', '/tree/node_modules/.bin/gulp'),
    ),
    '/tree/packages/a/node_modules/.bin/gulp',
  )
  assert.equal(
    resolvePrepareCommand(step, tree, present('/tree/node_modules/.bin/gulp')),
    '/tree/node_modules/.bin/gulp',
  )
  assert.equal(resolvePrepareCommand(step, tree, present()), 'gulp')
  assert.equal(
    resolvePrepareCommand({ command: 'node', args: [] }, tree, present()),
    process.execPath,
  )
})

test('the sidecar check lists the files with output the converted run has no console for', () => {
  const root = '/clone'
  const sidecar = [
    { file: '/clone/src/a.test.js', stream: 'stdout', text: 'one' },
    { file: '/clone/src/b.test.js', stream: 'stdout', text: 'two' },
    { file: '/clone/src/c.test.js', stream: 'stderr', text: 'three' },
    { stream: 'stdout', text: 'no file' },
  ]
    .map((entry) => JSON.stringify(entry))
    .join('\n')
  const run = makeRun([
    makeFile('src/a.test.js', [makeTest('src/a.test.js', ['t'])]),
    makeFile('src/b.test.js', [
      makeTest('src/b.test.js', ['t'], { console: [{ stream: 'stdout', text: 'two' }] }),
    ]),
  ])
  const check = checkSidecar(sidecar, run, root)
  assert.deepEqual(check, { files: 3, withConsole: 1, missing: ['src/a.test.js', 'src/c.test.js'] })
  assert.deepEqual(checkSidecar('', run, root), { files: 0, withConsole: 0, missing: [] })
})

test('a console entry on the file counts as console for it', () => {
  const run = makeRun([
    {
      ...makeFile('src/a.test.js', [makeTest('src/a.test.js', ['t'])]),
      console: [{ stream: 'stdout', text: 'x' }],
    },
  ])
  const sidecar = JSON.stringify({ file: '/clone/src/a.test.js', stream: 'stdout', text: 'x' })
  assert.equal(checkSidecar(sidecar, run, '/clone').withConsole, 1)
})

test('the sidecar check reads the real paths a runner prints under a symlinked root', () => {
  const run = makeRun([
    {
      ...makeFile('src/a.test.js', [makeTest('src/a.test.js', ['t'])]),
      console: [{ stream: 'stdout', text: 'x' }],
    },
  ])
  const sidecar = JSON.stringify({
    file: '/private/tmp/clone/src/a.test.js',
    stream: 'stdout',
    text: 'x',
  })
  assert.deepEqual(checkSidecar(sidecar, run, '/tmp/clone', ['/private/tmp/clone']), {
    files: 1,
    withConsole: 1,
    missing: [],
  })
})

test('runReference does not fail the sidecar check when the work root has a symlink in it', async () => {
  const { repo, work } = await workWithTree()
  const link = `${work}-link`
  await symlink(work, link)
  const meta = await runReference(repo, makeSubject(), 1, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: link,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
    runSubject: async (options) => {
      const real = await realpath(options.cwd)
      const entry = { file: path.join(real, 'src/a.test.js'), stream: 'stdout', text: 'x' }
      return subjectResult({
        run: makeRun([
          {
            ...makeFile('src/a.test.js', [makeTest('src/a.test.js', ['a'])]),
            console: [{ stream: 'stdout', text: 'x' }],
          },
        ]),
        sidecar: `${JSON.stringify(entry)}\n`,
      })
    },
  })
  assert.deepEqual(meta.sidecar, { files: 1, withConsole: 1, missing: [] })
})

test('a candidate run checks its sidecar as a reference run does, so a file with console and none in the run is missing', async () => {
  const { repo, work } = await workWithTree()
  const entry = { file: '/x', stream: 'stdout', text: 'x' }
  const meta = await runReference(repo, makeSubject(), 1, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
    candidate: { from: '/an/install', key: 'abc' },
    runSubject: async (options) => {
      const real = await realpath(options.cwd)
      const line = JSON.stringify({ ...entry, file: path.join(real, 'src/a.test.js') })
      return subjectResult({
        run: makeRun([
          {
            ...makeFile('src/a.test.js', [makeTest('src/a.test.js', ['a'])]),
            console: [{ stream: 'stdout', text: 'x' }],
          },
        ]),
        sidecar: `${line}\n`,
      })
    },
  })
  assert.deepEqual(meta.sidecar, { files: 1, withConsole: 1, missing: [] })
})

test('a candidate run whose runner returned no sidecar is HARNESS_SIDECAR_MISSING, not an empty one', async () => {
  const { repo, work } = await workWithTree()
  const { sidecar: _omitted, ...withoutSidecar } = subjectResult()
  await assert.rejects(
    runReference(repo, makeSubject(), 1, {
      tmpRoot: SHORT_TMP_ROOT,
      workRoot: work,
      deps: fakeDeps(() => undefined, REAL),
      unsandboxed: true,
      candidate: { from: '/an/install', key: 'abc' },
      runSubject: async () => withoutSidecar,
    }),
    (error: unknown) => error instanceof HarnessError && error.code === 'HARNESS_SIDECAR_MISSING',
  )
})

test('a run that fails after the clone removes the clone unless keepTree is set', async () => {
  const { repo, work, paths } = await workWithTree()
  const tree = path.join(paths.runs, 'demo', 'tree')
  const common = {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
    runSubject: async () => {
      assert.ok((await stat(tree)).isDirectory())
      throw new HarnessError('HARNESS_RUNNER_FAILED', 'boom')
    },
  }
  await assert.rejects(
    runReference(repo, makeSubject(), 1, common),
    hasCode('HARNESS_RUNNER_FAILED'),
  )
  await assert.rejects(stat(tree), 'the clone is gone')
  await assert.rejects(
    runReference(repo, makeSubject(), 1, {
      ...common,
      keepTree: true,
    }),
    hasCode('HARNESS_RUNNER_FAILED'),
  )
  await assert.rejects(stat(tree), 'the fixed location is empty again')
  assert.ok(
    (await stat(path.join(paths.runs, 'demo', '1', 'tree'))).isDirectory(),
    'keepTree keeps it, in the run directory',
  )
})

test('runReference clones the tree, runs the subject in it and writes run.json and meta.json', async () => {
  const { repo, work, paths } = await workWithTree()
  const subject = makeSubject({ env: { EXTRA: '1' } })
  const seen: SubjectOptions[] = []
  const sidecar = JSON.stringify({ file: '', stream: 'stdout', text: '' })
  const meta = await runReference(repo, subject, 1, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
    now: NOW,
    runSubject: async (options) => {
      seen.push(options)
      // The clone is really there, with the repository's files.
      assert.equal(await readFile(path.join(options.cwd, 'src/a.test.js'), 'utf8'), '')
      return subjectResult({ sidecar: `${sidecar}\n` })
    },
  })
  const options = seen[0]
  assert.ok(options !== undefined)
  const dir = path.join(paths.runs, 'demo', '1')
  const tree = path.join(paths.runs, 'demo', 'tree')
  assert.equal(options.cwd, tree)
  assert.equal(options.rootDir, tree)
  assert.equal(options.suite, 'demo')
  assert.deepEqual(options.argv, ['--ci'])
  assert.equal(options.timeoutMs, DEFAULT_SUBJECT_TIMEOUT_MS)
  assert.equal(options.outDir, path.join(dir, 'out'))
  assert.equal(options.env.EXTRA, '1')
  assert.equal(options.env.HOME, path.join(dir, 'home'))
  assert.ok(options.env.PATH?.startsWith(path.join(tree, 'node_modules', '.bin')))
  assert.equal(options.wrap, undefined, 'unsandboxed')
  assert.ok(options.fired instanceof Set)
  assert.equal(meta.tests, 2)
  assert.equal(meta.files, 1)
  assert.deepEqual(meta.statuses, { passed: 1, failed: 1 })
  assert.equal(meta.exitCode, 1)
  assert.equal(meta.runMs, 250)
  assert.equal(meta.startedAt, '2026-11-12T10:00:00.000Z')
  assert.equal(meta.runnerVersion, '30.5.2')
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8')), meta)
  assert.equal(JSON.parse(await readFile(runFile(paths, 'demo', 1), 'utf8')).suite, 'unit/suite')
  await assert.rejects(stat(tree), 'the clone is deleted afterwards')
  await assert.rejects(stat(path.join(dir, 'tree')), 'and not kept in the run directory')
  assert.deepEqual(await readRunMeta(paths, 'demo', 1), meta)
})

/** An installed tree whose package manager used a global virtual store: a relative link into the cache beside `src`. */
async function workWithStoreLink() {
  const made = await workWithTree()
  await writeTree(made.paths.cache, { 'links/jest/package.json': '{"name":"jest"}' })
  const modules = path.join(made.paths.src, 'packages/pkg/node_modules')
  await mkdir(modules, { recursive: true })
  // From src/packages/pkg/node_modules, four levels up is the repository's directory.
  await symlink('../../../../cache/links/jest', path.join(modules, 'jest'))
  return made
}

test('without a Seatbelt wrap the run gets its own copy of the cache, and a write to it leaves the shared cache alone', async () => {
  const { repo, work, paths } = await workWithStoreLink()
  const dir = path.join(paths.runs, 'demo', '1')
  const tree = path.join(paths.runs, 'demo', 'tree')
  const own = path.join(paths.runs, 'demo', 'cache')
  const seen: string[] = []
  const options = {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
    runSubject: async () => {
      seen.push(
        await readFile(path.join(tree, 'packages/pkg/node_modules/jest/package.json'), 'utf8'),
      )
      assert.ok(!(await lstat(own)).isSymbolicLink(), 'a clone, not a link')
      assert.equal(await realpath(own), path.join(await realpath(path.dirname(tree)), 'cache'))
      await writeFile(path.join(own, 'links/jest/package.json'), 'changed by the run')
      return subjectResult()
    },
  }
  await runReference(repo, makeSubject(), 1, options)
  assert.deepEqual(seen, ['{"name":"jest"}'])
  await assert.rejects(stat(own), { code: 'ENOENT' }, 'removed with the clone')
  assert.equal(
    await readFile(path.join(paths.cache, 'links/jest/package.json'), 'utf8'),
    '{"name":"jest"}',
    'the shared cache is untouched',
  )
  await runReference(repo, makeSubject(), 1, {
    ...options,
    keepTree: true,
  })
  assert.ok((await stat(path.join(dir, 'cache'))).isDirectory(), 'keepTree keeps the copy as well')
})

test('under the Seatbelt wrap the cache is a link to its real path', async () => {
  const { repo, work, paths } = await workWithStoreLink()
  const dir = path.join(paths.runs, 'demo')
  let linked = ''
  await runReference(repo, makeSubject(), 1, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    isolation: SEATBELT_HOST,
    runSubject: async () => {
      assert.ok((await lstat(path.join(dir, 'cache'))).isSymbolicLink())
      linked = await realpath(path.join(dir, 'cache'))
      return subjectResult()
    },
  })
  assert.equal(linked, await realpath(paths.cache))
})

test('a missing cache that the installed tree links into fails the run and says to install again', async () => {
  const { repo, work, paths } = await workWithStoreLink()
  await writeFile(
    paths.installFiles,
    'l\tpackages/pkg/node_modules/jest\t../../../../cache/links/jest\n',
  )
  await rm(paths.cache, { recursive: true })
  await assert.rejects(
    runReference(repo, makeSubject(), 1, {
      tmpRoot: SHORT_TMP_ROOT,
      workRoot: work,
      deps: fakeDeps(() => undefined, REAL),
      unsandboxed: true,
      runSubject: async () => subjectResult(),
    }),
    (error: unknown) => {
      assert.ok(error instanceof HarnessError)
      assert.equal(error.code, 'HARNESS_CORPUS_RUN_FAILED')
      assert.match(error.message, /install cache is missing/)
      assert.match(error.message, /corpus install <id>" again/)
      return true
    },
  )
})

test('a missing cache with no link into it is not an error', async () => {
  const { repo, work, paths } = await workWithTree()
  await writeFile(paths.installFiles, 'f\tnode_modules/a\t1\taa\nl\tnode_modules/b\t./a\n')
  await rm(paths.cache, { recursive: true, force: true })
  const meta = await runReference(repo, makeSubject(), 1, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
    runSubject: async () => subjectResult(),
  })
  assert.equal(meta.subject, 'demo')
})

test('the run profile reads the cache through the link but never gains write access to it', async () => {
  const { repo, work, paths } = await workWithStoreLink()
  const dir = path.join(paths.runs, 'demo', '1')
  let profile = ''
  await runReference(repo, makeSubject(), 1, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    isolation: SEATBELT_HOST,
    runSubject: async () => {
      profile = await readFile(path.join(dir, 'sandbox.sb'), 'utf8')
      return subjectResult()
    },
  })
  const cache = await realpath(paths.cache)
  assert.ok(!profile.includes(cache), 'the profile names the cache nowhere')
  const realDir = await realpath(dir)
  const writes = profile.split('\n').filter((line) => line.startsWith('(allow file-write*'))
  assert.ok(
    writes.some((line) => line.includes(realDir)),
    'the run directory is writable',
  )
  assert.ok(!writes.some((line) => line.includes(cache)), 'the cache is not')
  assert.ok(!profile.includes(`(deny file-read* (subpath "${cache}`))
})

test('keepTree leaves the clone, and a re-run replaces the run directory', async () => {
  const { repo, work, paths } = await workWithTree()
  const common = {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
    runSubject: async () => subjectResult(),
  }
  await runReference(repo, makeSubject(), 1, {
    ...common,
    keepTree: true,
  })
  const stale = path.join(paths.runs, 'demo', '1', 'stale.txt')
  await writeFile(stale, 'old')
  assert.ok((await stat(path.join(paths.runs, 'demo', '1', 'tree', 'package.json'))).isFile())
  await runReference(repo, makeSubject(), 1, common)
  await assert.rejects(stat(stale))
})

test('the sandboxed run wraps the runner and the prepare steps in the same profile', async () => {
  const { repo, work, paths } = await workWithTree({ 'node_modules/.bin/build': '#!/bin/sh\n' })
  const subject = makeSubject({
    prepare: [{ command: 'build', args: ['--fast'] }],
  })
  const deps = fakeDeps(() => undefined, REAL)
  let wrapped: { command: string; args: readonly string[] } | undefined
  const prepared: Call[] = []
  const copy = path.join(paths.runs, 'demo', '1', 'sandbox.sb')
  const spy = fakeDeps(async (call: Call) => {
    if (call.command === '/usr/bin/sandbox-exec') {
      prepared.push(call)
      // A prepare step can write anywhere the profile lets it, the run directory included.
      await writeFile(copy, '(version 1)\n(allow default)\n')
      return finished(0)
    }
    return undefined
  }, deps)
  await runReference(repo, subject, 1, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: spy,
    isolation: SEATBELT_HOST,
    runSubject: async (options) => {
      wrapped = options.wrap?.('node', ['x.js'])
      return subjectResult()
    },
  })
  assert.equal(prepared.length, 1)
  assert.equal(prepared[0]?.args[0], '-p', 'the profile is passed inline')
  assert.ok(prepared[0]?.args[2]?.endsWith('node_modules/.bin/build'))
  assert.deepEqual(prepared[0]?.args.slice(3), ['--fast'])
  assert.equal(prepared[0]?.options.cwd, path.join(paths.runs, 'demo', 'tree'))
  assert.equal(wrapped?.command, '/usr/bin/sandbox-exec')
  assert.equal(wrapped?.args[0], '-p')
  assert.equal(wrapped?.args[1], prepared[0]?.args[1], 'one profile for both')
  assert.match(wrapped?.args[1] ?? '', /^\(version 1\)/m, 'the profile text, not a path')
  assert.match(
    wrapped?.args[1] ?? '',
    /\(deny network\*\)/,
    'a step that rewrites the copy beside the run does not change the profile the runner gets',
  )
  assert.deepEqual(wrapped?.args.slice(2), ['node', 'x.js'])
})

test('in the bench container the run has no wrap at all', async () => {
  const { repo, work } = await workWithTree({ 'node_modules/.bin/build': '#!/bin/sh\n' })
  let wrap: unknown = 'unset'
  await runReference(repo, makeSubject(), 1, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(
      () => undefined,
      fakeDeps(() => undefined, REAL),
    ),
    isolation: CONTAINER_HOST,
    runSubject: async (options) => {
      wrap = options.wrap
      return subjectResult()
    },
  })
  assert.equal(wrap, undefined)
})

test('a Linux host outside the container refuses the run', async () => {
  const { repo, work } = await workWithTree({})
  await assert.rejects(
    runReference(repo, makeSubject(), 1, {
      tmpRoot: SHORT_TMP_ROOT,
      workRoot: work,
      deps: fakeDeps(() => undefined, REAL),
      isolation: { platform: 'linux', env: {} },
      runSubject: async () => subjectResult(),
    }),
    hasCode('HARNESS_CORPUS_NO_SANDBOX'),
  )
})

test('a prepare step that fails, or times out, stops the run before the runner starts', async () => {
  const { repo, work } = await workWithTree()
  const subject = makeSubject({ prepare: [{ command: 'build', args: ['x'] }] })
  let started = false
  const runSubject = async () => {
    started = true
    return subjectResult()
  }
  const fails = fakeDeps(
    (call: Call) => (call.command === 'build' ? finished(2, '', 'boom') : undefined),
    REAL,
  )
  await assert.rejects(
    runReference(repo, subject, 1, {
      tmpRoot: SHORT_TMP_ROOT,
      workRoot: work,
      deps: fails,
      unsandboxed: true,
      runSubject,
    }),
    (error: unknown) =>
      hasCode('HARNESS_CORPUS_RUN_FAILED')(error) &&
      String(error).includes('prepare "build x" exited 2') &&
      String(error).includes('boom'),
  )
  const slow = fakeDeps(
    (call: Call) =>
      call.command === 'build' ? finished(null, '', '', { timedOut: true }) : undefined,
    REAL,
  )
  await assert.rejects(
    runReference(repo, subject, 1, {
      tmpRoot: SHORT_TMP_ROOT,
      workRoot: work,
      deps: slow,
      unsandboxed: true,
      runSubject,
    }),
    /timed out/,
  )
  assert.equal(started, false)
})

test("a pnpm tree gives the runner NODE_PATH with its hoist directory, after the subject's own", async () => {
  const hoist = (n: string) => path.join(n, 'node_modules', '.pnpm', 'node_modules', 'react-native')
  const { repo, work, paths } = await workWithTree({ [hoist('.')]: '' })
  const seen: Array<string | undefined> = []
  const run = async (subject: ReturnType<typeof makeSubject>) => {
    await runReference(repo, subject, 1, {
      tmpRoot: SHORT_TMP_ROOT,
      workRoot: work,
      deps: fakeDeps(() => undefined, REAL),
      unsandboxed: true,
      runSubject: async (options) => {
        seen.push(options.env.NODE_PATH)
        return subjectResult()
      },
    })
  }
  await run(makeSubject())
  await run(makeSubject({ env: { NODE_PATH: '/own' } }))
  const tree = path.join(paths.runs, 'demo', 'tree')
  const dir = path.join(tree, 'node_modules', '.pnpm', 'node_modules')
  assert.deepEqual(seen, [dir, `/own${path.delimiter}${dir}`])
})

test('a tree without the hoist directory gives the runner no NODE_PATH', async () => {
  const { repo, work } = await workWithTree({ 'node_modules/left-pad/index.js': '' })
  const seen: Array<string | undefined> = []
  await runReference(repo, makeSubject(), 1, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
    runSubject: async (options) => {
      seen.push(options.env.NODE_PATH)
      return subjectResult()
    },
  })
  assert.deepEqual(seen, [undefined])
})

test('a subject deadline in the manifest is passed to the runner', async () => {
  const { repo, work } = await workWithTree()
  let timeout: number | undefined
  await runReference(repo, makeSubject({ timeoutMs: 5_000 }), 1, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
    runSubject: async (options) => {
      timeout = options.timeoutMs
      return subjectResult()
    },
  })
  assert.equal(timeout, 5_000)
})

test('a run that failed to convert leaves no meta.json, so it is not counted as finished', async () => {
  const { repo, work, paths } = await workWithTree()
  await assert.rejects(
    runReference(repo, makeSubject(), 1, {
      tmpRoot: SHORT_TMP_ROOT,
      workRoot: work,
      deps: fakeDeps(() => undefined, REAL),
      unsandboxed: true,
      runSubject: () => Promise.reject(new HarnessError('HARNESS_RUNNER_FAILED', 'bad json')),
    }),
    /bad json/,
  )
  assert.equal(await hasRun(paths, 'demo', 1), false)
  assert.deepEqual(await listRuns(paths, 'demo'), [])
})

test('listRuns names the finished runs in order; hasRun and readRunMeta agree', async () => {
  const { repo, work, paths } = await workWithTree()
  const common = {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
    runSubject: async () => subjectResult(),
  }
  assert.deepEqual(await listRuns(paths, 'demo'), [])
  for (const n of [3, 1, 2]) await runReference(repo, makeSubject(), n, common)
  await mkdir(path.join(paths.runs, 'demo', 'notes'), { recursive: true })
  await mkdir(path.join(paths.runs, 'demo', '4'), { recursive: true })
  assert.deepEqual(
    await listRuns(paths, 'demo'),
    [1, 2, 3],
    'a directory with no meta.json is unfinished',
  )
  assert.equal(await hasRun(paths, 'demo', 2), true)
  assert.equal(await hasRun(paths, 'demo', 4), false)
  assert.equal(await readRunMeta(paths, 'demo', 4), undefined)
  await writeFile(path.join(paths.runs, 'demo', '2', 'meta.json'), '{"subject":"demo"}')
  assert.equal(await readRunMeta(paths, 'demo', 2), undefined, 'a meta.json with fields missing')
  await rm(path.join(paths.runs, 'demo', '1'), { recursive: true })
  assert.deepEqual(await listRuns(paths, 'demo'), [2, 3])
})

// No option is refused today, so the parser is the real one made to refuse the named options.
const refusing =
  (...names: string[]): typeof parseJestCli =>
  (args) => {
    const parsed = parseJestCli(args)
    const given = (name: string): boolean => {
      const value: unknown = Reflect.get(parsed.argv, name)
      return value !== undefined && value !== false
    }
    return {
      argv: parsed.argv,
      diagnostics: names.filter(given).map((name) => ({
        level: 'error' as const,
        code: 'JEST_CLI_UNSUPPORTED',
        key: `--${name}`,
        message: `--${name} is not supported yet`,
      })),
    }
  }

test('candidateArgv drops the flags provino jest refuses, bare or with a value', () => {
  assert.deepEqual(
    candidateArgv(
      {
        argv: ['--ci', '--watchAll', '--maxWorkers=2', 'src/a.test.js'],
        provinoRefuses: [
          { flag: '--watchAll', reason: 'no watch' },
          { flag: '--maxWorkers', reason: 'read' },
        ],
      },
      refusing('watchAll', 'maxWorkers'),
    ),
    ['--ci', 'src/a.test.js'],
  )
  assert.deepEqual(candidateArgv({ argv: ['--ci'] }), ['--ci'])
})

test('candidateArgv drops a refused option by the parser: alias, kebab-case, separate value, with a test path kept', () => {
  const drop = (argv: string[], name: string): string[] =>
    candidateArgv(
      { argv, provinoRefuses: [{ flag: `--${name}`, reason: 'refused' }] },
      refusing(name),
    )
  assert.deepEqual(drop(['--ci', '-u', 'src/a.test.js'], 'updateSnapshot'), [
    '--ci',
    'src/a.test.js',
  ])
  assert.deepEqual(drop(['--update-snapshot', 'src/a.test.js'], 'updateSnapshot'), [
    'src/a.test.js',
  ])
  assert.deepEqual(drop(['--maxWorkers', '2', 'src/a.test.js'], 'maxWorkers'), ['src/a.test.js'])
  assert.deepEqual(drop(['-w', '2', '--ci', 'src/a.test.js'], 'maxWorkers'), [
    '--ci',
    'src/a.test.js',
  ])
  assert.deepEqual(drop(['--max-workers=2', '--ci', 'src/a.test.js'], 'maxWorkers'), [
    '--ci',
    'src/a.test.js',
  ])
  assert.deepEqual(drop(['--ci', 'src/a.test.js'], 'maxWorkers'), ['--ci', 'src/a.test.js'])
})

test('a candidate run runs provino jest from the given install in provino-<n>, beside the reference runs', async () => {
  const { repo, work, paths } = await workWithTree()
  const subject = makeSubject({
    argv: ['--ci', '--watchAll', 'src/a.test.js'],
    provinoRefuses: [{ flag: '--watchAll', reason: 'no watch' }],
  })
  const seen: SubjectOptions[] = []
  const meta = await runReference(repo, subject, 1, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
    now: NOW,
    candidate: { from: '/an/install', key: 'abc' },
    parseCli: refusing('watchAll'),
    runSubject: async (options) => {
      seen.push(options)
      return subjectResult({ runnerVersion: '0.1.0' })
    },
  })
  const options = seen[0]
  assert.ok(options !== undefined)
  const dir = path.join(paths.runs, 'demo', 'provino-1')
  assert.equal(options.runner, 'provino-jest')
  assert.deepEqual(options.argv, ['--ci', 'src/a.test.js'])
  assert.equal(options.from, '/an/install')
  assert.equal(options.cwd, path.join(paths.runs, 'demo', 'tree'))
  assert.equal(options.outDir, path.join(dir, 'out'))
  // The bin's caches default to the clone's node_modules and its temp directory is a short one of
  // the run's own, outside the run directory.
  assert.equal(path.dirname(options.env.TMPDIR ?? ''), await realpath(SHORT_TMP_ROOT))
  assert.match(path.basename(options.env.TMPDIR ?? ''), /^pvc-/)
  assert.equal(meta.runner, 'provino')
  assert.equal(meta.runnerVersion, '0.1.0')
  assert.deepEqual(meta.sidecar, { files: 0, withConsole: 0, missing: [] })
  assert.equal(await hasRun(paths, 'demo', 1, 'provino'), true)
  assert.equal(await hasRun(paths, 'demo', 1), false, 'not the reference run of the same number')
  assert.deepEqual(await listRuns(paths, 'demo'), [], 'a candidate run is never a reference run')
  assert.equal(
    JSON.parse(await readFile(runFile(paths, 'demo', 1, 'provino'), 'utf8')).suite,
    'unit/suite',
  )
  assert.deepEqual(await readRunMeta(paths, 'demo', 1, 'provino'), meta)
})

test('a candidate run of a Vitest subject is refused before anything is cloned', async () => {
  const { repo, work } = await workWithTree()
  await assert.rejects(
    runReference(repo, makeSubject({ runner: 'vitest' }), 1, {
      tmpRoot: SHORT_TMP_ROOT,
      workRoot: work,
      deps: fakeDeps(() => undefined, REAL),
      unsandboxed: true,
      candidate: { from: '/an/install', key: 'abc' },
      runSubject: async () => subjectResult(),
    }),
    hasCode('HARNESS_CORPUS_RUN_FAILED'),
  )
})

/** A run's short temp directory, as the run saw it: the `TMPDIR` its runner got. */
async function runTmpOf(
  workRoot: string,
  repo = makeRepo(),
  subject = makeSubject(),
  extra: Partial<Parameters<typeof runReference>[3]> = {},
) {
  const tmpRoot = await tempDir('short-tmp')
  let env: NodeJS.ProcessEnv = {}
  let present: boolean | undefined
  const tracked: string[] = []
  const forgotten: string[] = []
  const outcome = await runReference(repo, subject, 1, {
    workRoot,
    deps: fakeDeps(() => undefined, REAL),
    isolation: SEATBELT_HOST,
    tmpRoot,
    tmpDirs: { track: (dir) => tracked.push(dir), forget: (dir) => forgotten.push(dir) },
    runSubject: async (options) => {
      env = options.env
      present = (
        await stat(options.env.TMPDIR ?? '/nonexistent').catch(() => undefined)
      )?.isDirectory()
      return subjectResult()
    },
    ...extra,
  }).then(
    () => undefined,
    (error: unknown) => error,
  )
  return { tmpRoot, env, present, tracked, forgotten, outcome }
}

test("a run's TMPDIR is a short directory of its own, outside the run directory, and is gone afterwards", async () => {
  const { work, paths } = await workWithTree()
  const seen = await runTmpOf(work)
  assert.equal(seen.outcome, undefined)
  const tmp = seen.env.TMPDIR ?? assert.fail('no TMPDIR')
  const dir = path.join(paths.runs, 'demo', '1')
  assert.ok(!tmp.startsWith(dir), `${tmp} is inside the run directory`)
  assert.equal(path.dirname(tmp), await realpath(seen.tmpRoot))
  assert.match(path.basename(tmp), /^pvc-/)
  assert.ok(Buffer.byteLength(`${tmp}/rr-watcher-test-XXXXXX/overmind.sock`) < 104)
  assert.equal(seen.present, true, 'it exists while the runner runs')
  await assert.rejects(stat(tmp), 'and is removed after the run')
  assert.deepEqual(seen.tracked, [tmp], 'tracked for removal on exit')
  assert.deepEqual(seen.forgotten, [tmp], 'and forgotten once removed')
  assert.equal(seen.env.HOME, path.join(dir, 'home'), 'HOME stays in the run directory')
})

test('a run that fails removes its short temp directory too', async () => {
  const { work } = await workWithTree()
  const seen = await runTmpOf(work, makeRepo(), makeSubject(), {
    runSubject: async (options) => {
      seenTmp = options.env.TMPDIR
      throw new HarnessError('HARNESS_RUNNER_FAILED', 'boom')
    },
  })
  assert.ok(hasCode('HARNESS_RUNNER_FAILED')(seen.outcome))
  assert.ok(seenTmp !== undefined)
  await assert.rejects(stat(seenTmp))
  assert.deepEqual(seen.forgotten, seen.tracked)
})
let seenTmp: string | undefined

test('the run profile writes, and binds unix sockets, in the short temp directory and not in the temp root', async () => {
  const { work, paths } = await workWithTree()
  const seen = await runTmpOf(work)
  const tmp = seen.env.TMPDIR ?? assert.fail('no TMPDIR')
  const profile = await readFile(path.join(paths.runs, 'demo', '1', 'sandbox.sb'), 'utf8')
  const runReal = await realpath(path.join(paths.runs, 'demo', '1'))
  const treeReal = path.join(await realpath(path.join(paths.runs, 'demo')), 'tree')
  for (const dir of [runReal, treeReal, tmp]) {
    assert.ok(
      profile.includes(`(allow file-write* (subpath "${dir}"))`),
      `no file-write for ${dir}`,
    )
    assert.ok(
      profile.includes(`(allow network-outbound (remote unix-socket (subpath "${dir}")))`),
      `no socket connect for ${dir}`,
    )
    assert.ok(
      profile.includes(
        `(allow network-bind network-inbound (local unix-socket (subpath "${dir}")))`,
      ),
      `no socket bind for ${dir}`,
    )
  }
  const root = await realpath(seen.tmpRoot)
  assert.ok(!profile.includes(`(subpath "${root}")`), 'the temp root itself is never allowed')
  const writes = profile
    .split('\n')
    .filter((line) => line.startsWith('(allow file-write* (subpath'))
  assert.equal(
    writes.length,
    3,
    "the run directory, the subject's fixed tree location and the short temp directory, nothing else",
  )
  assert.ok(
    !profile.includes(`(subpath "${await realpath(path.join(paths.runs, 'demo'))}")`),
    "the subject's runs directory itself is never allowed",
  )
})

test('without a Seatbelt wrap the run still gets the short TMPDIR', async () => {
  const { work } = await workWithTree()
  const seen = await runTmpOf(work, makeRepo(), makeSubject(), { isolation: CONTAINER_HOST })
  assert.match(path.basename(seen.env.TMPDIR ?? ''), /^pvc-/)
  const unsandboxed = await runTmpOf(work, makeRepo(), makeSubject(), {
    unsandboxed: true,
  })
  assert.match(path.basename(unsandboxed.env.TMPDIR ?? ''), /^pvc-/)
})

test('a prepare step that names the repository package manager runs the pinned version through corepack, offline, from the run cache', async () => {
  const repo = makeRepo({
    install: { name: 'pnpm', version: '11.7.0', lockfile: 'pnpm-lock.yaml' },
  })
  const { work, paths } = await workWithTree()
  const subject = makeSubject({
    prepare: [
      { command: 'pnpm', args: ['build'] },
      { command: 'npm', args: ['run', 'x'] },
    ],
  })
  const prepared: Call[] = []
  await runReference(repo, subject, 1, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps((call) => {
      if (call.command.endsWith('/bin/pnpm') || call.command === 'npm') {
        prepared.push(call)
        return finished(0)
      }
      return undefined
    }, REAL),
    unsandboxed: true,
    runSubject: async () => subjectResult(),
  })
  const [manager, other] = prepared
  const dir = path.join(paths.runs, 'demo', '1')
  assert.equal(manager?.command, path.join(dir, 'bin', 'pnpm'), 'the step runs the shim')
  assert.deepEqual(manager?.args, ['build'])
  const cache = path.join(paths.runs, 'demo', 'cache')
  assert.equal(manager?.options.env?.COREPACK_HOME, path.join(cache, 'corepack'))
  assert.equal(manager?.options.env?.COREPACK_ENABLE_STRICT, '0')
  assert.equal(manager?.options.env?.COREPACK_ENABLE_NETWORK, '0')
  assert.equal(manager?.options.env?.COREPACK_ENABLE_DOWNLOAD_PROMPT, '0')
  assert.equal(manager?.options.env?.COREPACK_ENABLE_AUTO_PIN, '0')
  assert.equal(
    manager?.options.env?.pnpm_config_verify_deps_before_run,
    'false',
    'pnpm must not reinstall a tree the harness installed and fingerprinted',
  )
  assert.equal(other?.command, 'npm', 'another manager keeps its bare name')
  assert.deepEqual(other?.args, ['run', 'x'])
  assert.equal(
    other?.options.env?.COREPACK_HOME,
    path.join(cache, 'corepack'),
    'a script one step runs that calls the manager by name gets the same environment',
  )
})

test('a prepare step finds the repository package manager by name: a shim that execs the pinned corepack leads PATH, and the runner does not see it', async () => {
  const repo = makeRepo({
    install: { name: 'pnpm', version: '11.7.0', lockfile: 'pnpm-lock.yaml' },
  })
  const { work, paths } = await workWithTree()
  const subject = makeSubject({
    prepare: [
      { command: 'pnpm', args: ['build'] },
      { command: 'npm', args: ['run', 'x'] },
    ],
  })
  const seenEnv: NodeJS.ProcessEnv[] = []
  let shimText = ''
  let shimMode = 0
  let runnerPath: string | undefined
  const dir = path.join(paths.runs, 'demo', '1')
  const shim = path.join(dir, 'bin', 'pnpm')
  await runReference(repo, subject, 1, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps((call) => {
      if (call.command === shim || call.command === 'npm') {
        seenEnv.push(call.options.env ?? {})
        return finished(0)
      }
      return undefined
    }, REAL),
    unsandboxed: true,
    runSubject: async (options) => {
      shimText = await readFile(shim, 'utf8')
      shimMode = (await stat(shim)).mode & 0o777
      runnerPath = options.env.PATH
      return subjectResult()
    },
  })
  assert.equal(seenEnv.length, 2)
  for (const env of seenEnv) {
    assert.equal(
      env.PATH?.split(path.delimiter)[0],
      path.join(dir, 'bin'),
      'the shim directory leads PATH',
    )
  }
  assert.equal(shimText, `#!/bin/sh\nexec '${FAKE_COREPACK}' 'pnpm@11.7.0' "$@"\n`)
  assert.equal(shimMode, 0o755)
  assert.ok(!(runnerPath ?? '').includes(path.join(dir, 'bin')), 'the runner never sees the shim')
})

test('a subject with managerOnPath gives the runner the shim and the manager environment, with or without a manager prepare step', async () => {
  for (const prepare of [undefined, [{ command: 'npm', args: ['run', 'x'] }]] as const) {
    const repo = makeRepo({
      install: { name: 'pnpm', version: '11.7.0', lockfile: 'pnpm-lock.yaml' },
    })
    const { work, paths } = await workWithTree()
    const dir = path.join(paths.runs, 'demo', '1')
    const shim = path.join(dir, 'bin', 'pnpm')
    let runnerEnv: NodeJS.ProcessEnv = {}
    let shimText = ''
    await runReference(
      repo,
      makeSubject({ managerOnPath: true, ...(prepare === undefined ? {} : { prepare }) }),
      1,
      {
        tmpRoot: SHORT_TMP_ROOT,
        workRoot: work,
        deps: fakeDeps((call) => (call.command === 'npm' ? finished(0) : undefined), REAL),
        unsandboxed: true,
        runSubject: async (options) => {
          runnerEnv = options.env
          shimText = await readFile(shim, 'utf8')
          return subjectResult()
        },
      },
    )
    assert.equal(runnerEnv.PATH?.split(path.delimiter)[0], path.join(dir, 'bin'))
    assert.equal(runnerEnv.COREPACK_HOME, path.join(paths.runs, 'demo', 'cache', 'corepack'))
    assert.equal(runnerEnv.COREPACK_ENABLE_NETWORK, '0')
    assert.equal(runnerEnv.pnpm_config_verify_deps_before_run, 'false')
    assert.equal(shimText, `#!/bin/sh\nexec '${FAKE_COREPACK}' 'pnpm@11.7.0' "$@"\n`)
  }
})

test('without managerOnPath the runner sees neither the shim directory nor the manager variables', async () => {
  const { work, paths } = await workWithTree()
  let runnerEnv: NodeJS.ProcessEnv = {}
  await runReference(
    makeRepo({ install: { name: 'pnpm', version: '11.7.0', lockfile: 'pnpm-lock.yaml' } }),
    makeSubject({ prepare: [{ command: 'pnpm', args: ['build'] }] }),
    1,
    {
      tmpRoot: SHORT_TMP_ROOT,
      workRoot: work,
      deps: fakeDeps(
        (call) => (call.command.endsWith(path.join('bin', 'pnpm')) ? finished(0) : undefined),
        REAL,
      ),
      unsandboxed: true,
      runSubject: async (options) => {
        runnerEnv = options.env
        return subjectResult()
      },
    },
  )
  assert.ok(!(runnerEnv.PATH ?? '').includes(path.join(paths.runs, 'demo', '1', 'bin')))
  assert.equal(runnerEnv.COREPACK_HOME, undefined)
  assert.equal(runnerEnv.pnpm_config_verify_deps_before_run, undefined)
})

test('the shim quotes every path and runs a corepack .js file under this node', () => {
  assert.equal(
    managerShim(corepackCommand("/x y/it's/corepack.js", ['pnpm@11.7.0'])),
    `#!/bin/sh\nexec '${process.execPath}' '/x y/it'\\''s/corepack.js' 'pnpm@11.7.0' "$@"\n`,
  )
})

test('a repository without a prepare step for its manager gets no shim and no PATH change', async () => {
  const { work, paths } = await workWithTree()
  const seen: NodeJS.ProcessEnv[] = []
  await runReference(
    makeRepo({ install: { name: 'pnpm', version: '11.7.0', lockfile: 'pnpm-lock.yaml' } }),
    makeSubject({ prepare: [{ command: 'npm', args: ['run', 'x'] }] }),
    1,
    {
      tmpRoot: SHORT_TMP_ROOT,
      workRoot: work,
      deps: fakeDeps((call) => {
        if (call.command === 'npm') {
          seen.push(call.options.env ?? {})
          return finished(0)
        }
        return undefined
      }, REAL),
      unsandboxed: true,
      runSubject: async () => subjectResult(),
    },
  )
  assert.ok(!(seen[0]?.PATH ?? '').includes(path.join(paths.runs, 'demo', '1', 'bin')))
  await assert.rejects(stat(path.join(paths.runs, 'demo', '1', 'bin')))
})

test('a corepack that is a .js file runs under this node, inside the sandbox wrap', async () => {
  const repo = makeRepo({
    install: { name: 'pnpm', version: '11.7.0', lockfile: 'pnpm-lock.yaml' },
  })
  const { work, paths } = await workWithTree()
  const prepared: Call[] = []
  const deps = fakeDeps((call) => {
    if (call.command === '/usr/bin/sandbox-exec') {
      prepared.push(call)
      return finished(0)
    }
    return undefined
  }, REAL)
  await runReference(repo, makeSubject({ prepare: [{ command: 'pnpm', args: ['build'] }] }), 1, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: { ...deps, resolveCorepack: async () => '/x/corepack.js' },
    isolation: SEATBELT_HOST,
    runSubject: async () => subjectResult(),
  })
  const shim = path.join(paths.runs, 'demo', '1', 'bin', 'pnpm')
  assert.deepEqual(prepared[0]?.args.slice(2), [shim, 'build'])
  assert.equal(
    await readFile(shim, 'utf8'),
    `#!/bin/sh\nexec '${process.execPath}' '/x/corepack.js' 'pnpm@11.7.0' "$@"\n`,
  )
})

test('every run of a subject, reference and candidate alike, clones into one fixed tree, and keeps its outputs in its own directory', async () => {
  const { repo, work, paths } = await workWithTree()
  const seen: SubjectOptions[] = []
  const common = {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
    runSubject: async (options: SubjectOptions) => {
      seen.push(options)
      return subjectResult()
    },
  }
  await runReference(repo, makeSubject(), 1, common)
  await runReference(repo, makeSubject(), 2, common)
  await runReference(repo, makeSubject(), 1, {
    ...common,
    candidate: { from: '/an/install', key: 'abc' },
    parseCli: parseJestCli,
  })
  const tree = path.join(paths.runs, 'demo', 'tree')
  assert.deepEqual(
    seen.map((options) => [options.cwd, options.rootDir, options.env.NODE_PATH]),
    [0, 1, 2].map(() => [tree, tree, undefined]),
  )
  assert.deepEqual(
    seen.map((options) => options.outDir),
    ['1', '2', 'provino-1'].map((name) => path.join(paths.runs, 'demo', name, 'out')),
  )
  assert.deepEqual(
    seen.map((options) => options.env.HOME),
    ['1', '2', 'provino-1'].map((name) => path.join(paths.runs, 'demo', name, 'home')),
  )
  await assert.rejects(stat(tree), 'no tree is left in the fixed location')
  await assert.rejects(stat(path.join(paths.runs, 'demo', 'tree.lock')), 'nor its lock')
  assert.deepEqual(await listRuns(paths, 'demo'), [1, 2], 'the fixed location is never a run')
})

test('a run empties the fixed location before it clones: nothing an earlier run left is seen', async () => {
  const { repo, work, paths } = await workWithTree()
  const tree = path.join(paths.runs, 'demo', 'tree')
  await writeTree(tree, { 'left-behind.txt': 'old' })
  await writeTree(path.join(paths.runs, 'demo', 'cache'), { 'old.txt': 'old' })
  let listed: string[] = []
  await runReference(repo, makeSubject(), 1, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
    runSubject: async () => {
      listed = (await readdir(tree)).toSorted()
      return subjectResult()
    },
  })
  assert.deepEqual(listed, ['package.json', 'src'], 'a fresh clone of the installed tree')
  await assert.rejects(stat(path.join(paths.runs, 'demo', 'cache')))
})

test('keepTree moves the tree and its cache into the run directory, where its links into the cache still resolve', async () => {
  const { repo, work, paths } = await workWithStoreLink()
  await runReference(repo, makeSubject(), 2, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
    keepTree: true,
    runSubject: async () => subjectResult(),
  })
  const dir = path.join(paths.runs, 'demo', '2')
  assert.equal(
    await readFile(path.join(dir, 'tree', 'packages/pkg/node_modules/jest/package.json'), 'utf8'),
    '{"name":"jest"}',
  )
  await assert.rejects(stat(path.join(paths.runs, 'demo', 'tree')), 'the fixed location is empty')
  await assert.rejects(stat(path.join(paths.runs, 'demo', 'cache')))
})

test('a run of a subject whose tree another live run holds fails clearly and leaves that tree alone', async () => {
  const { repo, work, paths } = await workWithTree()
  const tree = path.join(paths.runs, 'demo', 'tree')
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let entered: () => void = () => undefined
  const started = new Promise<void>((resolve) => {
    entered = resolve
  })
  const common = {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
  }
  const first = runReference(repo, makeSubject(), 1, {
    ...common,
    runSubject: async () => {
      entered()
      await held
      assert.ok(
        (await stat(path.join(tree, 'package.json'))).isFile(),
        'the first run kept its tree',
      )
      return subjectResult()
    },
  })
  await started
  let secondStarted = false
  await assert.rejects(
    runReference(repo, makeSubject(), 2, {
      ...common,
      runSubject: async () => {
        secondStarted = true
        return subjectResult()
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof HarnessError)
      assert.equal(error.code, 'HARNESS_CORPUS_RUN_FAILED')
      assert.match(error.message, /another run holds the subject's tree/)
      assert.match(error.message, new RegExp(`pid ${process.pid}`))
      return true
    },
  )
  assert.equal(secondStarted, false)
  release()
  await first
  assert.equal(await hasRun(paths, 'demo', 1), true)
  assert.equal(await hasRun(paths, 'demo', 2), false)
})

test('a lock left by a process that is gone is taken over; one held by a live process is not', async () => {
  const { repo, work, paths } = await workWithTree()
  const lock = path.join(paths.runs, 'demo', 'tree.lock')
  await mkdir(path.dirname(lock), { recursive: true })
  await writeFile(lock, '424242\n')
  const asked: number[] = []
  const tracked: string[] = []
  const forgotten: string[] = []
  const common = {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
    treeLocks: {
      track: (file: string) => tracked.push(file),
      forget: (file: string) => forgotten.push(file),
    },
    runSubject: async () => {
      assert.equal(await readFile(lock, 'utf8'), `${process.pid}\n`, 'the lock names this run')
      return subjectResult()
    },
  }
  await runReference(repo, makeSubject(), 1, {
    ...common,
    treeLockHost: {
      alive: (pid) => {
        asked.push(pid)
        return false
      },
    },
  })
  assert.deepEqual(asked, [424242])
  assert.deepEqual(tracked, [lock], 'removed on exit if a signal ends the run')
  assert.deepEqual(forgotten, [lock])
  await assert.rejects(stat(lock), 'released after the run')

  await writeFile(lock, '424242\n')
  await assert.rejects(
    runReference(repo, makeSubject(), 2, { ...common, treeLockHost: { alive: () => true } }),
    hasCode('HARNESS_CORPUS_RUN_FAILED'),
  )
  assert.equal(await readFile(lock, 'utf8'), '424242\n', "another run's lock is left alone")
  assert.deepEqual(
    (await readdir(path.dirname(lock))).filter((name) => name.startsWith('tree.lock.')),
    [],
    'no pending lock file is left behind',
  )
})

test('of several runs that find the same stale lock at once, exactly one takes it over', async () => {
  const { paths } = await workWithTree()
  const where = subjectTree(paths, 'demo')
  await mkdir(path.dirname(where.lock), { recursive: true })
  for (let round = 0; round < 25; round++) {
    await writeFile(where.lock, '424242\n')
    const claims = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        claimTree(where, 'demo', {
          alive: (pid) => pid === process.pid,
          groupAlive: () => false,
          signalGroup: () => undefined,
          graceMs: 0,
        }),
      ),
    )
    assert.equal(
      claims.filter((claim) => claim.status === 'fulfilled').length,
      1,
      `round ${round}: one winner`,
    )
    for (const claim of claims) {
      if (claim.status === 'rejected') assert.ok(hasCode('HARNESS_CORPUS_RUN_FAILED')(claim.reason))
    }
    assert.equal(await readFile(where.lock, 'utf8'), `${process.pid}\n`)
  }
  assert.deepEqual(
    (await readdir(path.dirname(where.lock))).filter((name) => name.startsWith('tree.lock.')),
    [],
    'no pending or stale lock file is left behind',
  )
})

test('the lock names each process group the run starts, the prepare steps and the runner alike', async () => {
  const { repo, work, paths } = await workWithTree({ 'node_modules/.bin/build': '#!/bin/sh\n' })
  const lock = path.join(paths.runs, 'demo', 'tree.lock')
  const seen: unknown[] = []
  await runReference(repo, makeSubject({ prepare: [{ command: 'build', args: [] }] }), 1, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(async (call: Call) => {
      // The clone's commands record no group; only the prepare step does.
      if (call.options.onGroup === undefined) return undefined
      call.options.onGroup(999)
      seen.push(parseTreeLock(await readFile(lock, 'utf8')))
      return finished(0)
    }, REAL),
    unsandboxed: true,
    runSubject: async (options) => {
      options.onGroup?.(4321)
      seen.push(parseTreeLock(await readFile(lock, 'utf8')))
      return subjectResult()
    },
  })
  assert.deepEqual(seen, [
    { pid: process.pid, group: 999 },
    { pid: process.pid, group: 4321 },
  ])
  await assert.rejects(stat(lock), 'released after the run')
})

test('a stale lock whose process group still runs has that group ended before the run takes the tree', async () => {
  const { repo, work, paths } = await workWithTree()
  const lock = path.join(paths.runs, 'demo', 'tree.lock')
  await mkdir(path.dirname(lock), { recursive: true })
  const left = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    detached: true,
    stdio: 'ignore',
  })
  const ended = new Promise<NodeJS.Signals | null>((resolve) =>
    left.once('exit', (_code, signal) => resolve(signal)),
  )
  const pgid = left.pid ?? assert.fail('no pid')
  try {
    await writeFile(lock, `424242\ngroup ${pgid}\n`)
    let ran = false
    await runReference(repo, makeSubject(), 1, {
      tmpRoot: SHORT_TMP_ROOT,
      workRoot: work,
      deps: fakeDeps(() => undefined, REAL),
      unsandboxed: true,
      treeLockHost: { alive: (pid) => pid === process.pid },
      runSubject: async () => {
        ran = true
        return subjectResult()
      },
    })
    assert.equal(ran, true)
    assert.equal(await ended, 'SIGTERM', 'the group was ended before the run')
  } finally {
    left.kill('SIGKILL')
  }
})

test('a stale lock whose process group cannot be ended refuses the run and names the group', async () => {
  const { repo, work, paths } = await workWithTree()
  const lock = path.join(paths.runs, 'demo', 'tree.lock')
  await mkdir(path.dirname(lock), { recursive: true })
  await writeFile(lock, '424242\ngroup 777\n')
  const signals: string[] = []
  let ran = false
  await assert.rejects(
    runReference(repo, makeSubject(), 1, {
      tmpRoot: SHORT_TMP_ROOT,
      workRoot: work,
      deps: fakeDeps(() => undefined, REAL),
      unsandboxed: true,
      treeLockHost: {
        alive: () => false,
        groupAlive: () => true,
        signalGroup: (pgid, signal) => signals.push(`${pgid} ${signal}`),
        graceMs: 0,
      },
      runSubject: async () => {
        ran = true
        return subjectResult()
      },
    }),
    (error: unknown) => {
      assert.ok(hasCode('HARNESS_CORPUS_RUN_FAILED')(error))
      assert.ok(error instanceof HarnessError)
      assert.match(error.message, /process group 777/)
      assert.match(error.message, /kill -KILL -777/)
      return true
    },
  )
  assert.equal(ran, false)
  assert.deepEqual(signals, ['777 SIGTERM', '777 SIGKILL'])
  assert.equal(await readFile(lock, 'utf8'), '424242\ngroup 777\n', 'the lock is left as found')
  assert.deepEqual(
    (await readdir(path.dirname(lock))).filter((name) => name.startsWith('tree.lock.')),
    [],
    'no pending lock or takeover marker is left behind',
  )
})

// ---- a tree held for timed runs (the kill-check) ----

const JEST_PACKAGE = {
  'node_modules/jest/package.json': JSON.stringify({
    version: '30.2.0',
    bin: { jest: 'bin/jest.js' },
  }),
  'node_modules/jest/bin/jest.js': '',
}

/** A directory where `provino` resolves, as a packed install's does. */
async function candidateInstall(): Promise<string> {
  const dir = await tempDir('held-candidate')
  await writeTree(dir, {
    'node_modules/provino/package.json': JSON.stringify({
      version: '0.1.0-rc.9',
      bin: { provino: 'dist/cli.js' },
    }),
    'node_modules/provino/dist/cli.js': '',
  })
  return dir
}

function showConfig(projects: readonly { rootDir: string; cacheDirectory: string }[]): string {
  return `a config printed this\n${JSON.stringify({ configs: projects, globalConfig: {}, version: '30.2.0' }, null, '  ')}\n`
}

test("holdSubjectTree clones and prepares once, and builds both runners' commands in the one tree", async () => {
  const { repo, work, paths } = await workWithTree(JEST_PACKAGE)
  const from = await candidateInstall()
  const subject = makeSubject({
    argv: ['--ci', '--watchAll'],
    provinoRefuses: [{ flag: '--watchAll', reason: 'no watch' }],
    prepare: [{ command: 'gulp', args: ['build'] }],
  })
  const deps = fakeDeps((call) => {
    if (call.command === 'gulp') return finished(0)
    if (call.args.includes('--showConfig')) {
      return finished(0, showConfig([{ rootDir: '/r', cacheDirectory: '/c' }]))
    }
    return undefined
  }, REAL)
  const held = await holdSubjectTree(repo, subject, {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps,
    unsandboxed: true,
    candidate: { from, key: 'k1' },
    parseCli: refusing('watchAll'),
  })
  let tmp: string | undefined
  try {
    const tree = path.join(paths.runs, 'demo', 'tree')
    assert.equal(held.tree, tree)
    assert.equal(held.cwd, tree)
    assert.equal(deps.calls.filter((call) => call.command === 'gulp').length, 1)
    assert.deepEqual(held.jest.argv, [
      process.execPath,
      path.join(await realpath(tree), 'node_modules/jest/bin/jest.js'),
      '--ci',
      '--watchAll',
    ])
    assert.equal(held.jest.version, '30.2.0')
    assert.deepEqual(held.provino?.argv, [
      process.execPath,
      path.join(await realpath(from), 'node_modules/provino/dist/cli.js'),
      'jest',
      '--ci',
    ])
    assert.equal(held.provino?.version, '0.1.0-rc.9')
    // A built bin needs no Node argument, and the bin's own arguments stay apart from Node's.
    assert.deepEqual(held.provino?.nodeArgs, [])
    assert.deepEqual(held.provino?.args, ['jest', '--ci'])
    // Other pieces go to the right process: Node's before the bin, the bin's after it.
    assert.deepEqual(
      held.provino?.argvWith({ nodeArgs: ['--cpu-prof'], args: ['jest', '--json'] }),
      [
        process.execPath,
        '--cpu-prof',
        path.join(await realpath(from), 'node_modules/provino/dist/cli.js'),
        'jest',
        '--json',
      ],
    )
    // One HOME and one TMPDIR for the tree's whole life, so a cache under TMPDIR stays put.
    tmp = held.env.TMPDIR
    assert.ok(tmp?.includes('pvc-'))
    assert.equal(held.env.HOME, path.join(paths.runs, 'demo', 'bench', 'home'))
    // The run directory beside the tree, which every run may write (a profile goes there).
    assert.equal(held.runDir, path.join(paths.runs, 'demo', 'bench'))
    assert.deepEqual(await held.jestProjects(), [{ rootDir: '/r', cacheDirectory: '/c' }])
    const shown = deps.calls.find((call) => call.args.includes('--showConfig'))
    assert.equal(shown?.options.cwd, tree)
    assert.equal(shown?.options.env?.TMPDIR, tmp)
    // The tree is the held one's until it is released.
    await assert.rejects(
      runReference(repo, makeSubject(), 1, {
        tmpRoot: SHORT_TMP_ROOT,
        workRoot: work,
        deps,
        unsandboxed: true,
        runSubject: async () => subjectResult(),
      }),
      hasCode('HARNESS_CORPUS_RUN_FAILED'),
    )
    assert.deepEqual(await listRuns(paths, 'demo'), [], 'the held tree is no numbered run')
  } finally {
    await held.release()
    await held.release()
  }
  await assert.rejects(stat(held.tree), 'the clone is gone')
  await assert.rejects(stat(tmp ?? ''), 'the temp directory is gone')
  await assert.rejects(stat(path.join(paths.runs, 'demo', 'tree.lock')), 'the lock is free')
})

test("a held tree writes a caller's process groups into its lock and keeps the subject's own run timeout", async () => {
  const { repo, work, paths } = await workWithTree(JEST_PACKAGE)
  const held = await holdSubjectTree(repo, makeSubject({ timeoutMs: 45 * 60_000 }), {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
  })
  try {
    held.recordGroup(424242)
    const lock = await readFile(path.join(paths.runs, 'demo', 'tree.lock'), 'utf8')
    assert.match(
      lock,
      /^group 424242$/m,
      'a timed run killed with the bench is ended by the next claim',
    )
    assert.equal(held.timeoutMs, 45 * 60_000)
  } finally {
    await held.release()
  }
  const defaulted = await holdSubjectTree(repo, makeSubject(), {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps: fakeDeps(() => undefined, REAL),
    unsandboxed: true,
  })
  try {
    assert.equal(defaulted.timeoutMs, DEFAULT_SUBJECT_TIMEOUT_MS)
  } finally {
    await defaulted.release()
  }
})

test('holdSubjectTree wraps every command in the sandbox, the showConfig run too', async () => {
  const { repo, work } = await workWithTree(JEST_PACKAGE)
  const deps = fakeDeps(
    (call) =>
      call.args.includes('--showConfig')
        ? finished(0, showConfig([{ rootDir: '/r', cacheDirectory: '/c' }]))
        : undefined,
    REAL,
  )
  const held = await holdSubjectTree(repo, makeSubject(), {
    tmpRoot: SHORT_TMP_ROOT,
    workRoot: work,
    deps,
    isolation: SEATBELT_HOST,
  })
  try {
    assert.equal(held.jest.argv[0], '/usr/bin/sandbox-exec')
    assert.equal(held.jest.argv[1], '-p')
    assert.equal(held.provino, undefined, 'no candidate, no provino command')
    const withFlag = held.jest.argvWith({ nodeArgs: ['--cpu-prof'] })
    assert.equal(withFlag[0], '/usr/bin/sandbox-exec', 'argvWith keeps the wrap')
    assert.ok(withFlag.indexOf('--cpu-prof') < withFlag.indexOf(held.jest.bin))
    await held.jestProjects()
    const shown = deps.calls.find((call) => call.args.includes('--showConfig'))
    assert.equal(shown?.command, '/usr/bin/sandbox-exec')
  } finally {
    await held.release()
  }
})

test('a held tree whose prepare step fails is released before the error', async () => {
  const { repo, work, paths } = await workWithTree(JEST_PACKAGE)
  const subject = makeSubject({ prepare: [{ command: 'gulp', args: [] }] })
  await assert.rejects(
    holdSubjectTree(repo, subject, {
      tmpRoot: SHORT_TMP_ROOT,
      workRoot: work,
      deps: fakeDeps((call) => (call.command === 'gulp' ? finished(2) : undefined), REAL),
      unsandboxed: true,
    }),
    (error: unknown) =>
      error instanceof HarnessError &&
      error.code === 'HARNESS_CORPUS_RUN_FAILED' &&
      /demo held tree: prepare "gulp "/.test(error.message),
  )
  await assert.rejects(stat(path.join(paths.runs, 'demo', 'tree')))
  await assert.rejects(stat(path.join(paths.runs, 'demo', 'tree.lock')))
})

test('parseShowConfig reads every project, and refuses output with none', () => {
  assert.deepEqual(
    parseShowConfig(
      showConfig([
        { rootDir: '/a', cacheDirectory: '/tmp/jest_1' },
        { rootDir: '/b', cacheDirectory: '/b/.cache' },
      ]),
      'demo',
    ),
    [
      { rootDir: '/a', cacheDirectory: '/tmp/jest_1' },
      { rootDir: '/b', cacheDirectory: '/b/.cache' },
    ],
  )
  for (const text of ['', 'not json', JSON.stringify({ configs: [{ rootDir: '/a' }] })]) {
    assert.throws(() => parseShowConfig(text, 'demo'), hasCode('HARNESS_CORPUS_RUN_FAILED'))
  }
})
