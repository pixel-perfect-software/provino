// `provino-harness corpus` over a temporary work directory, with fakes for the machine-facing
// parts: the sandbox probe, the package manager and the runner. The pieces behind each action have
// their own tests under `corpus/`; here it is the command's decisions: what it refuses, what it
// skips, what it writes, and its exit codes.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'provino'
import { subjectFiles, writeSubjectFlaky } from '../corpus/files.ts'
import { type CorpusRepo, defaultManifestPath, readCorpusManifest } from '../corpus/manifest.ts'
import { candidateRunDir, repoPaths } from '../corpus/paths.ts'
import { readRunMeta, runReference } from '../corpus/run.ts'
import { fakeDeps, finished, makeRule, tempDir, writeTree } from '../corpus/test-support.ts'
import { HarnessError } from '../errors.ts'
import { parseCommandLine } from '../internal/cli-args.ts'
import { runProcess } from '../run-process.ts'
import type { SubjectResult } from '../run-subject.ts'
import { makeFile, makeRun, makeTest } from '../test-support.ts'
import { type CorpusEnvironment, corpusCommand, each } from './corpus.ts'

const REPO = 'jest-extended'
const SUBJECT = 'jest-extended'
const TODAY = '2026-11-12'
const manifest = await readCorpusManifest()
const found = manifest.repos.find((candidate) => candidate.id === REPO)
if (found === undefined) throw new Error(`the manifest has no ${REPO}`)
const repo: CorpusRepo = found

function command(...argv: string[]) {
  const parsed = parseCommandLine(['corpus', ...argv])
  assert.equal(parsed.command, 'corpus')
  if (parsed.command !== 'corpus') throw new Error('unreachable')
  return parsed
}

/** What the fake `prepareCandidate` hands every `--candidate` command. */
const FAKE_INSTALL = {
  dir: '/work/_provino/0123456789abcdef',
  version: '0.1.0',
  key: '0123456789abcdef',
  reused: false,
}

/** One status per test title, for run number `n`. */
type Plan = (n: number) => Record<string, 'passed' | 'failed'>

const STEADY: Plan = () => ({ a: 'passed', b: 'passed' })

interface Harness {
  readonly work: string
  readonly corpusDir: string
  readonly paths: ReturnType<typeof repoPaths>
  readonly started: number[]
  readonly out: string[]
  readonly err: string[]
  readonly env: { -readonly [K in keyof CorpusEnvironment]?: CorpusEnvironment[K] }
  run(...argv: string[]): Promise<number>
}

/** A work directory with an extracted tree, and an environment whose runner follows `plan`. */
async function setup(
  options: {
    plan?: Plan
    probe?: CorpusEnvironment['probe']
    cloneReason?: string
    deps?: CorpusEnvironment['deps']
    manifestPath?: string
  } = {},
): Promise<Harness> {
  const work = await tempDir('cmd')
  const corpusDir = await tempDir('cmd-committed')
  const paths = repoPaths(work, repo)
  await writeTree(paths.src, { 'package.json': '{}' })
  await writeFile(paths.srcMarker, `${repo.sha}\n`)
  const started: number[] = []
  const plan = options.plan ?? STEADY
  const real = { run: runProcess, resolveCorepack: async () => '/fake/corepack' }
  const env: Harness['env'] = {
    workRoot: work,
    prepareCandidate: async () => FAKE_INSTALL,
    corpusDir,
    manifestPath: options.manifestPath ?? defaultManifestPath(),
    now: () => new Date(`${TODAY}T10:00:00Z`),
    deps: options.deps ?? real,
    probe: options.probe ?? (async () => ({ ok: true, lines: ['  tcp blocked'], problems: [] })),
    cloneUnsupportedReason: async () => options.cloneReason,
    runReference: (r, subject, n, runOptions) => {
      started.push(n)
      return runReference(r, subject, n, {
        tmpRoot: tmpdir(),
        ...runOptions,
        deps: real,
        unsandboxed: true,
        runSubject: async (subjectOptions): Promise<SubjectResult> => ({
          run: makeRun(
            [
              makeFile(
                'src/a.test.js',
                Object.entries(plan(n)).map(([title, status]) =>
                  makeTest('src/a.test.js', [title], { status }),
                ),
              ),
            ],
            { suite: subjectOptions.suite },
          ),
          runnerVersion: '30.5.2',
          exitCode: 0,
          rawPath: '',
          raw: '',
          process: finished(0, '', '', { wallMs: 10 }),
        }),
      })
    },
  }
  const out: string[] = []
  const err: string[] = []
  return {
    work,
    corpusDir,
    paths,
    started,
    out,
    err,
    env,
    run: (...argv) =>
      corpusCommand(
        command(...argv),
        { out: (text) => out.push(text), err: (text) => err.push(text) },
        env,
      ),
  }
}

/** The install record `corpus install` leaves, with the offline re-install verified. */
async function recordInstall(
  h: Harness,
  offlineOk = true,
  target: CorpusRepo = repo,
): Promise<void> {
  const paths = repoPaths(h.work, target)
  await mkdir(paths.dir, { recursive: true })
  await writeTree(paths.src, { 'package.json': '{}' })
  await writeFile(paths.srcMarker, `${target.sha}\n`)
  await writeFile(
    paths.installRecord,
    JSON.stringify({
      id: target.id,
      sha: target.sha,
      packageManager: { name: 'npm', version: '11.19.1' },
      command: ['corepack', 'npm@11.19.1', 'ci'],
      wallMs: 4000,
      installedAt: '2026-11-12T09:00:00.000Z',
      fingerprint: 'f'.repeat(64),
      fingerprintFiles: 3,
      runnerVersions: { [SUBJECT]: '30.5.2' },
      ...(offlineOk
        ? {
            offline: {
              ok: true,
              wallMs: 900,
              verifiedAt: '2026-11-12T09:30:00.000Z',
              fingerprint: 'f'.repeat(64),
            },
          }
        : {}),
    }),
  )
}

const text = (lines: readonly string[]) => lines.join('')

test('probe prints each attempt and says the sandbox holds', async () => {
  const h = await setup()
  assert.equal(await h.run('probe'), 0)
  assert.match(text(h.out), /tcp blocked/)
  assert.match(text(h.out), /the sandbox holds/)
})

test('a probe that finds a leak ends the command with 1 and prints why', async () => {
  const h = await setup({
    probe: () =>
      Promise.reject(
        new HarnessError('HARNESS_CORPUS_SANDBOX_LEAK', 'tcp connected under the profile'),
      ),
  })
  assert.equal(await h.run('probe'), 1)
  assert.match(text(h.err), /HARNESS_CORPUS_SANDBOX_LEAK/)
  assert.doesNotMatch(text(h.out), /the sandbox holds/)
})

test('run refuses when the probe throws, and starts nothing', async () => {
  const h = await setup({
    probe: () => Promise.reject(new HarnessError('HARNESS_CORPUS_SANDBOX_LEAK', 'leak')),
  })
  await recordInstall(h)
  assert.equal(await h.run('run', REPO), 1)
  assert.deepEqual(h.started, [])
  assert.match(text(h.err), /leak/)
})

test('run probes once for the command, however many repositories, and refuses one that is not installed', async () => {
  let probes = 0
  const h = await setup({
    probe: async () => {
      probes++
      return { ok: true, lines: [], problems: [] }
    },
  })
  assert.equal(await h.run('run', REPO), 1)
  assert.equal(probes, 1)
  assert.deepEqual(h.started, [])
  assert.match(text(h.err), /not installed at \w+ .*run "corpus install jest-extended" first/)
})

test('run probes once for a pilot of several repositories, and the clone check runs once too', async () => {
  let probes = 0
  let clones = 0
  const h = await setup({
    probe: async () => {
      probes++
      return { ok: true, lines: [], problems: [] }
    },
  })
  h.env.cloneUnsupportedReason = async () => {
    clones++
    return undefined
  }
  assert.equal(await h.run('run', '--pilot'), 1, 'none is installed')
  assert.equal(probes, 1)
  assert.equal(clones, 1)
  assert.equal(text(h.err).match(/not installed at/g)?.length, 8)
})

test('a work directory that cannot clone gets one loud warning with the reason and the cost, and the runs go on', async () => {
  const h = await setup({ cloneReason: 'cp -cR exited 1: Operation not supported' })
  await recordInstall(h)
  assert.equal(await h.run('run', REPO), 0)
  const warnings = h.err.filter((line) => line.startsWith('WARNING'))
  assert.equal(warnings.length, 1)
  assert.match(warnings[0] ?? '', /Operation not supported/)
  assert.match(warnings[0] ?? '', /10 to 50 times slower/)
  assert.deepEqual(h.started, [1, 2, 3])
})

test('a work directory that clones prints no warning', async () => {
  const h = await setup()
  await recordInstall(h)
  assert.equal(await h.run('run', REPO), 0)
  assert.doesNotMatch(text(h.err), /WARNING/)
})

test('run on one subject runs only that subject, even with --force, and not its siblings', async () => {
  const sibling = manifest.repos.find((candidate) => candidate.id === 'styled-components')
  if (sibling === undefined) throw new Error('no styled-components in the manifest')
  const h = await setup()
  await recordInstall(h, true, sibling)
  const ran: string[] = []
  h.env.runReference = async (r, subject, n) => {
    ran.push(`${subject.id}#${n}`)
    return {
      repo: r.id,
      subject: subject.id,
      n,
      startedAt: '2026-11-12T10:00:00.000Z',
      runner: subject.runner,
      runnerVersion: subject.runnerVersion,
      cloneMs: 1,
      prepareMs: 1,
      runMs: 1,
      exitCode: 0,
      tests: 1,
      files: 1,
      statuses: { passed: 1 },
      fired: [],
      sidecar: { files: 0, withConsole: 0, missing: [] },
    }
  }
  assert.equal(await h.run('run', 'styled-components-native', '--force'), 0)
  assert.deepEqual(ran, [
    'styled-components-native#1',
    'styled-components-native#2',
    'styled-components-native#3',
  ])
  ran.length = 0
  assert.equal(await h.run('run', 'styled-components'), 0)
  assert.deepEqual(
    [...new Set(ran.map((entry) => entry.split('#')[0]))],
    ['styled-components', 'styled-components-native'],
    'a repository id takes all its subjects',
  )
})

test('each works on 3 repositories at once and prints in order, naming the ones that failed', async () => {
  const repos = manifest.repos.slice(0, 7)
  let active = 0
  let most = 0
  const out: string[] = []
  const err: string[] = []
  // The first finishes last, so output in order proves the printing waits for its turn.
  const delays = [40, 5, 5, 5, 5, 5, 5]
  const code = await each(
    repos,
    { out: (line) => out.push(line), err: (line) => err.push(line) },
    async (r) => {
      active++
      most = Math.max(most, active)
      await new Promise((resolve) => setTimeout(resolve, delays[repos.indexOf(r)]))
      active--
      if (r.id === repos[3]?.id) throw new HarnessError('HARNESS_CORPUS_FETCH_FAILED', 'no')
      return `ok ${r.id}`
    },
    3,
  )
  assert.equal(code, 1)
  assert.equal(most, 3)
  assert.deepEqual(
    out.map((line) => line.trim()),
    repos.map((r, i) => (i === 3 ? `FAIL ${r.id}` : `ok ${r.id}`)),
  )
  assert.match(text(err), /HARNESS_CORPUS_FETCH_FAILED/)
})

test('each is sequential unless told otherwise, and a bug is not a failed repository', async () => {
  const repos = manifest.repos.slice(0, 3)
  let active = 0
  let most = 0
  await each(repos, { out: () => {}, err: () => {} }, async (r) => {
    active++
    most = Math.max(most, active)
    await new Promise((resolve) => setTimeout(resolve, 2))
    active--
    return r.id
  })
  assert.equal(most, 1)
  await assert.rejects(
    each(repos, { out: () => {}, err: () => {} }, () => Promise.reject(new TypeError('a bug')), 3),
    TypeError,
  )
})

test('run makes the runs per subject, skips finished ones and redoes them with --force', async () => {
  const h = await setup()
  await recordInstall(h)
  assert.equal(await h.run('run', REPO, '--runs', '3'), 0)
  assert.deepEqual(h.started, [1, 2, 3])
  assert.match(text(h.out), /ran {2}jest-extended #1: 2 tests \(passed 2\)/)
  h.started.length = 0
  h.out.length = 0
  assert.equal(await h.run('run', REPO, '--runs', '4'), 0)
  assert.deepEqual(h.started, [4], 'runs 1 to 3 are on disk')
  assert.match(text(h.out), /have jest-extended #1/)
  h.started.length = 0
  assert.equal(await h.run('run', REPO, '--runs', '3', '--force'), 0)
  assert.deepEqual(h.started, [1, 2, 3])
})

test('run notes an offline re-install that has not been verified, but still runs', async () => {
  const h = await setup()
  await recordInstall(h, false)
  assert.equal(await h.run('run', REPO, '--runs', '3'), 0)
  assert.match(text(h.out), /note jest-extended: the offline re-install has not been verified/)
})

test('a run that fails is reported, stops that subject and exits 1', async () => {
  const h = await setup()
  await recordInstall(h)
  h.env.runReference = () => {
    h.started.push(0)
    return Promise.reject(new HarnessError('HARNESS_CORPUS_RUN_FAILED', 'prepare exited 2'))
  }
  assert.equal(await h.run('run', REPO, '--runs', '3'), 1)
  assert.deepEqual(h.started, [0], 'the later runs of the subject are not tried')
  assert.match(text(h.out), /FAIL jest-extended #1/)
  assert.match(text(h.err), /prepare exited 2/)
})

test('an unexpected error is not swallowed as a failed repository', async () => {
  const h = await setup()
  await recordInstall(h)
  h.env.runReference = () => Promise.reject(new TypeError('a bug'))
  await assert.rejects(h.run('run', REPO), TypeError)
})

test('flaky writes flaky.json from the runs, and needs at least two', async () => {
  const h = await setup({ plan: (n) => ({ a: 'passed', b: n === 2 ? 'failed' : 'passed' }) })
  await recordInstall(h)
  assert.equal(await h.run('flaky', REPO), 1, 'no runs yet')
  assert.match(text(h.err), /0 runs on disk, 2 or more needed/)
  await h.run('run', REPO, '--runs', '3')
  assert.equal(await h.run('flaky', REPO), 0)
  const flaky = JSON.parse(await readFile(path.join(h.corpusDir, SUBJECT, 'flaky.json'), 'utf8'))
  assert.deepEqual(flaky, { keys: ['src/a.test.js::b#0'] })
  assert.match(text(h.out), /jest-extended: 1 flaky of 2 tests/)
})

test('self-diff exits 0 on identical runs and 1 on a status change the flaky list does not name', async () => {
  const steady = await setup()
  await recordInstall(steady)
  await steady.run('run', REPO, '--runs', '3')
  assert.equal(await steady.run('self-diff', REPO, '--today', TODAY), 1, 'no flaky.json yet')
  assert.match(text(steady.err), /no flaky\.json; run "corpus flaky jest-extended" first/)
  await steady.run('flaky', REPO)
  assert.equal(await steady.run('self-diff', REPO, '--today', TODAY), 0)
  assert.match(text(steady.out), /jest-extended 1-2: status 2\/2.*unexplained diffs 0/)

  const noisy = await setup({ plan: (n) => ({ a: 'passed', b: n === 2 ? 'failed' : 'passed' }) })
  await recordInstall(noisy)
  await mkdir(path.join(noisy.corpusDir, SUBJECT), { recursive: true })
  await writeFile(path.join(noisy.corpusDir, SUBJECT, 'flaky.json'), '{"keys":[]}\n')
  assert.equal(await noisy.run('self-diff', REPO, '--today', TODAY), 1)
  assert.match(text(noisy.out), /FAIL jest-extended/)
})

test('self-diff needs two runs on disk', async () => {
  const h = await setup()
  await recordInstall(h)
  await h.run('run', REPO, '--runs', '3')
  await rm0(path.join(h.paths.runs, SUBJECT, '2'))
  await rm0(path.join(h.paths.runs, SUBJECT, '3'))
  await mkdir(path.join(h.corpusDir, SUBJECT), { recursive: true })
  await writeFile(path.join(h.corpusDir, SUBJECT, 'flaky.json'), '{"keys":[]}\n')
  assert.equal(await h.run('self-diff', REPO), 1)
  assert.match(text(h.err), /1 runs on disk, 2 or more needed/)
})

test('gate passes for 3 identical runs with a verified offline re-install, and writes the JSON report', async () => {
  // 100 tests so that nothing flaky would matter; every one passes in every run.
  const plan: Plan = () =>
    Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`t${i}`, 'passed' as const]))
  const h = await setup({ plan })
  await recordInstall(h)
  await h.run('run', REPO, '--runs', '3')
  await h.run('flaky', REPO)
  const out = path.join(h.work, 'report', 'g0.json')
  assert.equal(await h.run('gate', REPO, '--today', TODAY, '--out', out), 0)
  assert.match(text(h.out), /G0 on the pilot: PASS/)
  const report = JSON.parse(await readFile(out, 'utf8'))
  assert.equal(report.pass, true)
  assert.equal(report.subjects[0].subject, SUBJECT)
  assert.equal(report.subjects[0].comparedTests, 100)
})

test('gate exits 1 when the offline re-install was never verified', async () => {
  const h = await setup()
  await recordInstall(h, false)
  await h.run('run', REPO, '--runs', '3')
  await h.run('flaky', REPO)
  const out = path.join(h.work, 'g0.json')
  assert.equal(await h.run('gate', REPO, '--today', TODAY, '--out', out), 1)
  assert.match(text(h.out), /G0 on the pilot: FAIL/)
  assert.ok((await stat(out)).isFile(), 'the report is written for a failure too')
})

test('gate exits 1 without a flaky list, naming the command that makes it', async () => {
  const h = await setup()
  await recordInstall(h)
  await h.run('run', REPO, '--runs', '3')
  assert.equal(await h.run('gate', REPO, '--out', path.join(h.work, 'g0.json')), 1)
  assert.match(text(h.err), /no flaky\.json; run "corpus flaky jest-extended" first/)
})

test('clean removes the tree, runs, install record and listing; --everything removes the repository directory', async () => {
  const h = await setup()
  await recordInstall(h)
  await h.run('run', REPO, '--runs', '3')
  await writeFile(path.join(h.paths.dir, `${repo.sha}.tar.gz`), 'tarball')
  await writeFile(h.paths.installFiles, 'd\tnode_modules\n')
  assert.equal(await h.run('clean', REPO), 0)
  for (const gone of [
    h.paths.src,
    h.paths.srcMarker,
    h.paths.runs,
    h.paths.installRecord,
    h.paths.installFiles,
  ]) {
    await assert.rejects(stat(gone), gone)
  }
  assert.ok(
    (await stat(path.join(h.paths.dir, `${repo.sha}.tar.gz`))).isFile(),
    'the tarball stays',
  )
  assert.equal(await h.run('clean', REPO, '--everything'), 0)
  await assert.rejects(stat(h.paths.dir))
})

test('fetch reports a repository that failed, counts the verified ones, and exits 1', async () => {
  const h = await setup({ deps: fakeDeps(() => finished(22, '', 'curl: (22) 404')) })
  await rm0(h.paths.dir)
  assert.equal(await h.run('fetch', REPO, '--verify-only'), 1)
  assert.match(text(h.out), /FAIL jest-extended/)
  assert.match(text(h.out), /0 of 1 tarballs verified/)
  assert.match(text(h.err), /HARNESS_CORPUS_FETCH_FAILED/)
})

test('install fails for a repository with no extracted tree', async () => {
  const h = await setup()
  await rm0(h.paths.srcMarker)
  assert.equal(await h.run('install', REPO), 1)
  assert.match(text(h.err), /HARNESS_CORPUS_NOT_INSTALLED/)
})

test('install --offline probes the sandbox first', async () => {
  let probed = false
  const h = await setup({
    probe: async () => {
      probed = true
      throw new HarnessError('HARNESS_CORPUS_SANDBOX_LEAK', 'leak')
    },
  })
  assert.equal(await h.run('install', REPO, '--offline'), 1)
  assert.equal(probed, true)
})

const OVERLAY_TEXT = '{"lockfileVersion":3}'
const OVERLAY_ID = 'testing-library-dom'

/** A copy of the manifest whose `${OVERLAY_ID}` entry commits `overlay`, and a corpus directory with (or without) the file. */
async function overlayManifest(
  h: Harness,
  overlay: { before?: string; sha256?: string } = {},
  committed: string | null = OVERLAY_TEXT,
): Promise<string> {
  const target = manifest.repos.find((candidate) => candidate.id === OVERLAY_ID)
  assert.ok(target !== undefined)
  const root = JSON.parse(await readFile(defaultManifestPath(), 'utf8'))
  const entry = root.repos.find((candidate: { id: string }) => candidate.id === OVERLAY_ID)
  entry.install.overlay = {
    before: overlay.before ?? target.commitDate,
    sha256: overlay.sha256 ?? createHash('sha256').update(OVERLAY_TEXT).digest('hex'),
  }
  const file = path.join(await tempDir('cmd-overlay'), 'manifest.json')
  await writeFile(file, JSON.stringify(root, null, 2))
  if (committed !== null)
    await writeTree(h.corpusDir, { [`${OVERLAY_ID}/package-lock.json`]: committed })
  return file
}

test('every action but lock refuses a committed lockfile that is missing, edited or for another pin, before anything runs', async () => {
  const cases: [string, { before?: string; sha256?: string }, string | null, RegExp][] = [
    ['missing', {}, null, /not there/],
    ['edited', { sha256: 'c'.repeat(64) }, OVERLAY_TEXT, /sha256/],
    ['re-pinned', { before: '2026-01-01T00:00:00Z' }, OVERLAY_TEXT, /commit date/],
  ]
  for (const [, overlay, committed, message] of cases) {
    for (const action of ['fetch', 'install', 'gate']) {
      const deps = fakeDeps(() => finished(0))
      const h = await setup({ deps })
      h.env.manifestPath = await overlayManifest(h, overlay, committed)
      assert.equal(await h.run(action, OVERLAY_ID), 1, action)
      assert.match(text(h.err), message)
      assert.match(text(h.err), new RegExp(`corpus lock ${OVERLAY_ID}`))
      assert.equal(deps.calls.length, 0, 'nothing ran')
    }
  }
})

test('a committed lockfile that matches lets the action go on, and lock never asks for it', async () => {
  const good = await setup({ deps: fakeDeps(() => finished(22, '', 'curl: (22) 404')) })
  good.env.manifestPath = await overlayManifest(good)
  assert.equal(await good.run('fetch', OVERLAY_ID, '--verify-only'), 1)
  assert.match(text(good.err), /HARNESS_CORPUS_FETCH_FAILED/, 'it got as far as the download')
  const waiting = await setup({ deps: fakeDeps(() => finished(22, '', 'curl: (22) 404')) })
  waiting.env.manifestPath = await overlayManifest(waiting, { sha256: 'c'.repeat(64) }, null)
  assert.equal(await waiting.run('lock', OVERLAY_ID), 1)
  assert.match(text(waiting.err), /HARNESS_CORPUS_FETCH_FAILED/, 'lock got as far as the download')
})

test('pin leaves the manifest as it was when a repository stops, and says so', async () => {
  const dir = await tempDir('cmd-pin')
  const copy = path.join(dir, 'manifest.json')
  await cp(defaultManifestPath(), copy)
  const before = await readFile(copy, 'utf8')
  const h = await setup({
    manifestPath: copy,
    deps: fakeDeps((call) => (call.command === 'gh' ? finished(1, '', 'HTTP 422') : undefined)),
  })
  assert.equal(await h.run('pin', REPO), 1)
  assert.match(text(h.out), /FAIL jest-extended/)
  assert.match(text(h.err), /the manifest was not written/)
  assert.equal(await readFile(copy, 'utf8'), before)
})

test('an id that is not in the manifest is a usage error, exit 2', async () => {
  const h = await setup()
  assert.equal(await h.run('flaky', 'no-such-repo'), 2)
  assert.match(text(h.err), /no corpus repository or subject "no-such-repo"/)
})

test('flaky, self-diff and gate take one subject of a repository whose other subject has no runs', async () => {
  // A two-subject repository; only its second subject has runs, copied from a one-subject repo's
  // (running it would run its prepare step).
  const two = manifest.repos.find((candidate) => candidate.id === 'styled-components')
  assert.ok(two)
  const [other, first] = two.subjects
  assert.ok(first && other)
  const plan: Plan = () =>
    Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`t${i}`, 'passed' as const]))
  const h = await setup({ plan })
  await recordInstall(h)
  await recordInstall(h, true, two)
  await h.run('run', SUBJECT, '--runs', '3')
  await cp(path.join(h.paths.runs, SUBJECT), path.join(repoPaths(h.work, two).runs, first.id), {
    recursive: true,
  })
  assert.equal(await h.run('flaky', other.id), 1, 'a subject with no runs is still refused')
  assert.equal(await h.run('flaky', first.id), 0)
  assert.match(text(h.out), new RegExp(`${first.id}: 0 flaky of 100 tests`))
  assert.equal(await h.run('self-diff', first.id, '--today', TODAY), 0)
  const out = path.join(h.work, 'g0.json')
  assert.equal(await h.run('gate', first.id, '--today', TODAY, '--out', out), 0)
  const report = JSON.parse(await readFile(out, 'utf8'))
  assert.deepEqual(
    report.subjects.map((row: { subject: string }) => row.subject),
    [first.id],
  )
})

test('flaky, self-diff and gate refuse a title mask that matches no title in the first run, naming the subject, file and pattern', async () => {
  const h = await setup()
  await recordInstall(h)
  await h.run('run', REPO, '--runs', '3')
  const root = JSON.parse(await readFile(defaultManifestPath(), 'utf8'))
  const entry = root.repos.find((candidate: { id: string }) => candidate.id === REPO)
  entry.subjects[0].titleMasks = [{ file: 'src/a.test.js', pattern: 'no such title' }]
  const file = path.join(await tempDir('cmd-masks'), 'manifest.json')
  await writeFile(file, JSON.stringify(root, null, 2))
  h.env.manifestPath = file
  for (const action of ['flaky', 'self-diff', 'gate']) {
    h.err.length = 0
    const args = action === 'flaky' ? [] : ['--today', TODAY]
    assert.equal(await h.run(action, REPO, ...args), 1, action)
    assert.match(
      text(h.err),
      /jest-extended: titleMasks entry for src\/a\.test\.js with pattern no such title matched no title/,
    )
  }
})

/** The runs a candidate test needs: reference runs on disk, a flaky list, a candidate that fails `b`. */
async function setupRead(
  consoleTexts: { readonly reference: readonly string[]; readonly candidate: readonly string[] } = {
    reference: [],
    candidate: [],
  },
): Promise<Harness> {
  const h = await setup()
  await recordInstall(h)
  await writeSubjectFlaky(SUBJECT, [], { workRoot: h.work, corpusDir: h.corpusDir })
  const reference = h.env.runReference
  if (reference === undefined) throw new Error('no runReference')
  h.env.runReference = (r, subject, n, runOptions) => {
    const candidate = runOptions.candidate !== undefined
    return runReference(r, subject, n, {
      tmpRoot: tmpdir(),
      ...runOptions,
      deps: { run: runProcess, resolveCorepack: async () => '/fake/corepack' },
      unsandboxed: true,
      runSubject: async (subjectOptions): Promise<SubjectResult> => ({
        run: makeRun(
          [
            {
              ...makeFile('src/a.test.js', [
                makeTest('src/a.test.js', ['a']),
                makeTest('src/a.test.js', ['b'], {
                  status: candidate ? 'failed' : 'passed',
                }),
              ]),
              ...(consoleTexts.reference.length + consoleTexts.candidate.length === 0
                ? {}
                : {
                    console: (candidate ? consoleTexts.candidate : consoleTexts.reference).map(
                      (text) => ({ stream: 'stderr' as const, level: 'warn', text }),
                    ),
                  }),
            },
          ],
          {
            suite: subjectOptions.suite,
            ...(candidate ? { runner: 'provino:jest' } : {}),
          },
        ),
        runnerVersion: '30.5.2',
        exitCode: 0,
        rawPath: '',
        raw: '',
        // A candidate run keeps its console through the sidecar too, so it returns one.
        sidecar: '',
        process: finished(0, '', '', { wallMs: 10 }),
      }),
    })
  }
  return h
}

test('--candidate provino runs once by default, stores provino-1, prints the parity line and saves the report, exit 0 below parity 1', async () => {
  const h = await setupRead()
  assert.equal(await h.run('run', REPO), 0)
  h.out.length = 0
  assert.equal(await h.run('run', REPO, '--candidate', 'provino'), 0)
  const dir = candidateRunDir(h.paths, SUBJECT, 1)
  assert.match(text(h.out), /ran {2}jest-extended provino #1:/)
  const line = h.out.find((part) => part.startsWith('read '))
  assert.ok(line !== undefined)
  assert.match(line, /status 1\/2 \(50\.0%\)/)
  assert.match(line, /unexplained diffs 2 \(file-status 1, status 1\)/)
  assert.ok(line.includes(path.join(dir, 'parity.json')))
  const report = JSON.parse(await readFile(path.join(dir, 'parity.json'), 'utf8'))
  assert.equal(report.counts.statusMatched, 1)
  assert.equal(report.candidate.runner, 'provino:jest')
  await stat(path.join(dir, 'run.json'))
  // Resumable: a second call has the run and reads it again; --force redoes it.
  h.out.length = 0
  assert.equal(await h.run('run', REPO, '--candidate', 'provino'), 0)
  assert.match(text(h.out), /have jest-extended provino #1/)
  assert.match(text(h.out), /read jest-extended provino #1/)
})

test('--candidate provino installs the packed Provino once per command, before any run, and runs every candidate from it', async () => {
  const h = await setupRead()
  assert.equal(await h.run('run', REPO), 0)
  const order: string[] = []
  const prepared: string[] = []
  h.env.prepareCandidate = async (workRoot) => {
    order.push('prepare')
    prepared.push(workRoot)
    return { ...FAKE_INSTALL, reused: true }
  }
  const reference = h.env.runReference
  if (reference === undefined) throw new Error('no runReference')
  const froms: (string | undefined)[] = []
  h.env.runReference = (r, subject, n, runOptions) => {
    order.push(`run ${n}`)
    froms.push(runOptions.candidate?.from)
    return reference(r, subject, n, runOptions)
  }
  h.out.length = 0
  assert.equal(await h.run('run', REPO, '--candidate', 'provino', '--runs', '2'), 0, text(h.err))
  expect(order).toEqual(['prepare', 'run 1', 'run 2'])
  expect(prepared).toEqual([h.work])
  expect(froms).toEqual([FAKE_INSTALL.dir, FAKE_INSTALL.dir])
  expect(text(h.out)).toContain(
    `reuse provino 0.1.0, packed from this checkout, in ${FAKE_INSTALL.dir}`,
  )
})

test('candidate packs and installs Provino alone, runs nothing, and fails when the install cannot be made', async () => {
  const h = await setupRead()
  const prepared: string[] = []
  h.env.prepareCandidate = async (workRoot) => {
    prepared.push(workRoot)
    return FAKE_INSTALL
  }
  assert.equal(await h.run('candidate'), 0, text(h.err))
  expect(prepared).toEqual([h.work])
  expect(h.started).toEqual([])
  expect(text(h.out)).toContain(
    `provino 0.1.0, packed from this checkout, in ${FAKE_INSTALL.dir} (install key ${FAKE_INSTALL.key})`,
  )
  h.env.prepareCandidate = async () => {
    throw new HarnessError('HARNESS_CORPUS_RUN_FAILED', 'provino has no dist: run pnpm build first')
  }
  assert.equal(await h.run('candidate'), 1)
  expect(text(h.err)).toContain('run pnpm build first')
})

test('--candidate provino stops before any run when the packed install cannot be made', async () => {
  const h = await setupRead()
  assert.equal(await h.run('run', REPO), 0)
  h.started.length = 0
  h.env.prepareCandidate = async () => {
    throw new HarnessError('HARNESS_CORPUS_RUN_FAILED', 'provino has no dist: run pnpm build first')
  }
  assert.equal(await h.run('run', REPO, '--candidate', 'provino'), 1)
  expect(text(h.err)).toContain('run pnpm build first')
  expect(h.started).toEqual([])
})

test('a stored candidate run is kept only for the install it was made from: no key, or another, runs again', async () => {
  const h = await setupRead()
  assert.equal(await h.run('run', REPO), 0)
  assert.equal(await h.run('run', REPO, '--candidate', 'provino'), 0)
  expect((await readRunMeta(h.paths, SUBJECT, 1, 'provino'))?.installKey).toBe(FAKE_INSTALL.key)
  h.out.length = 0
  assert.equal(await h.run('run', REPO, '--candidate', 'provino'), 0)
  expect(text(h.out)).toMatch(/have jest-extended provino #1/)

  // Another build's install: the stored run is not this build's.
  h.env.prepareCandidate = async () => ({ ...FAKE_INSTALL, key: 'fedcba9876543210' })
  h.out.length = 0
  assert.equal(await h.run('run', REPO, '--candidate', 'provino'), 0)
  expect(text(h.out)).toMatch(/ran {2}jest-extended provino #1/)
  expect((await readRunMeta(h.paths, SUBJECT, 1, 'provino'))?.installKey).toBe('fedcba9876543210')

  // A run made before the key was recorded has none.
  const metaPath = path.join(candidateRunDir(h.paths, SUBJECT, 1), 'meta.json')
  const { installKey: _gone, ...bare } = JSON.parse(await readFile(metaPath, 'utf8'))
  await writeFile(metaPath, JSON.stringify(bare))
  h.out.length = 0
  assert.equal(await h.run('run', REPO, '--candidate', 'provino'), 0)
  expect(text(h.out)).toMatch(/ran {2}jest-extended provino #1/)
})

test('--candidate provino prepares nothing until a run is about to be decided: no install record, or no reference run, never packs', async () => {
  const none = await setupRead()
  let prepared = 0
  none.env.prepareCandidate = async () => {
    prepared++
    return FAKE_INSTALL
  }
  // No reference run on disk yet.
  assert.equal(await none.run('run', REPO, '--candidate', 'provino'), 1)
  expect(prepared).toBe(0)
  const bare = await setup()
  bare.env.prepareCandidate = none.env.prepareCandidate
  // No install record for the repository.
  assert.equal(await bare.run('run', REPO, '--candidate', 'provino'), 1)
  expect(prepared).toBe(0)
})

test('a reference run never packs or installs Provino', async () => {
  const h = await setup()
  await recordInstall(h)
  h.env.prepareCandidate = async () => {
    throw new Error('a reference run must not prepare a candidate')
  }
  assert.equal(await h.run('run', REPO), 0, text(h.err))
})

test('--candidate provino counts console on its own, beside the status, message and snapshot figures', async () => {
  // Jest warned once; the candidate warned twice (the parity diff this read exists to trace).
  const h = await setupRead({ reference: ['warn A'], candidate: ['warn A', 'warn A'] })
  assert.equal(await h.run('run', REPO), 0)
  h.out.length = 0
  assert.equal(await h.run('run', REPO, '--candidate', 'provino'), 0)
  const line = h.out.find((part) => part.startsWith('read '))
  assert.ok(line !== undefined)
  assert.match(line, /status 1\/2 \(50\.0%\)/, 'status parity is computed as before')
  assert.match(line, /snapshot [^,]*, console 0\/1 \(0\.0%\),/)
  assert.match(line, /unexplained diffs 2 \(file-status 1, status 1\)/, 'console is not among them')
  const dir = candidateRunDir(h.paths, SUBJECT, 1)
  const report = JSON.parse(await readFile(path.join(dir, 'parity.json'), 'utf8'))
  assert.equal(report.counts.statusMatched, 1)
  assert.deepEqual(report.diffs.map((diff: { kind: string }) => diff.kind).toSorted(), [
    'file-status',
    'status',
  ])
  assert.equal(report.console.compared, 1)
  assert.equal(report.console.matched, 0)
  assert.deepEqual(
    report.console.diffs.map((diff: { kind: string; key: string }) => [diff.kind, diff.key]),
    [['console', 'src/a.test.js']],
  )
  assert.match(text(h.out), /sidecar ok/)
})

test('--candidate provino reads console that matches as 1/1', async () => {
  const h = await setupRead({ reference: ['warn A'], candidate: ['warn A'] })
  assert.equal(await h.run('run', REPO), 0)
  h.out.length = 0
  assert.equal(await h.run('run', REPO, '--candidate', 'provino'), 0)
  const line = h.out.find((part) => part.startsWith('read '))
  assert.match(line ?? '', /console 1\/1 \(100\.0%\),/)
})

test('--candidate provino warns for each rule scoped to its pair that matched no diff, saves the list in parity.json and exits 0', async () => {
  const h = await setupRead()
  assert.equal(await h.run('run', REPO), 0)
  const rule = (id: string, keyGlob: string, pair: [string, string], expires?: string) =>
    makeRule({ id, keyGlob, pair, ...(expires === undefined ? {} : { expires }) })
  await writeFile(
    subjectFiles(SUBJECT, h.corpusDir).exclusions,
    JSON.stringify({
      rules: [
        rule('div/matched', 'src/a.test.js::b#0', ['jest', 'provino:jest']),
        rule('div/never', 'nothing', ['jest', 'provino:jest']),
        rule('div/other-pair', 'nothing', ['jest', 'provino:vitest']),
        rule('div/expired', 'src/a.test.js::b#0', ['jest', 'provino:jest'], '2026-01-01'),
      ],
    }),
  )
  h.out.length = 0
  assert.equal(await h.run('run', REPO, '--candidate', 'provino'), 0)
  const warns = h.out.filter((part) => part.startsWith('WARN rule '))
  assert.equal(warns.length, 2)
  assert.match(warns[0] ?? '', /div\/never.*jest.*provino:jest.*excluded no diff/)
  assert.match(warns[1] ?? '', /div\/expired.*expired on 2026-01-01/)
  assert.doesNotMatch(warns[1] ?? '', /remove it/)
  const dir = candidateRunDir(h.paths, SUBJECT, 1)
  const report = JSON.parse(await readFile(path.join(dir, 'parity.json'), 'utf8'))
  assert.deepEqual(report.unusedPairRules, ['div/never', 'div/expired'])
})

test('--candidate provino does not call a pair-scoped console rule unused when it excluded a console diff', async () => {
  const h = await setupRead({ reference: ['warn A'], candidate: ['warn A', 'warn A'] })
  assert.equal(await h.run('run', REPO), 0)
  const consoleRule = (id: string, keyGlob: string) =>
    makeRule({
      id,
      keyGlob,
      kinds: ['console'],
      pair: ['jest', 'provino:jest'],
    })
  await writeFile(
    subjectFiles(SUBJECT, h.corpusDir).exclusions,
    JSON.stringify({
      rules: [
        consoleRule('div/console-used', 'src/a.test.js'),
        consoleRule('div/console-never', 'nothing'),
      ],
    }),
  )
  h.out.length = 0
  assert.equal(await h.run('run', REPO, '--candidate', 'provino'), 0, text(h.err))
  const warns = h.out.filter((part) => part.startsWith('WARN rule '))
  assert.equal(warns.length, 1)
  assert.match(warns[0] ?? '', /div\/console-never/)
  const dir = candidateRunDir(h.paths, SUBJECT, 1)
  const report = JSON.parse(await readFile(path.join(dir, 'parity.json'), 'utf8'))
  assert.deepEqual(report.unusedPairRules, ['div/console-never'])
})

test('--candidate provino marks a read that compared nothing with WARN, and still exits 0', async () => {
  const h = await setupRead()
  assert.equal(await h.run('run', REPO), 0)
  // Every reference test is flaky, so none is compared.
  await writeSubjectFlaky(SUBJECT, ['src/a.test.js::a#0', 'src/a.test.js::b#0'], {
    workRoot: h.work,
    corpusDir: h.corpusDir,
  })
  h.out.length = 0
  assert.equal(await h.run('run', REPO, '--candidate', 'provino'), 0)
  const line = h.out.find((part) => part.includes('against jest'))
  assert.ok(line !== undefined)
  assert.match(line, /WARN nothing was compared/)
  assert.match(line, /status 0\/0 \(n\/a\)/)
})

test('--candidate provino without a reference run is an error naming what to run first', async () => {
  const h = await setupRead()
  assert.equal(await h.run('run', REPO, '--candidate', 'provino'), 1)
  assert.match(
    text(h.err),
    /reference run 1 is missing; run "corpus run jest-extended" \(or --force to redo all three\)/,
  )
  assert.deepEqual(h.started, [], 'nothing ran')
})

test('--candidate provino without a flaky list is an error, not an empty list', async () => {
  const h = await setupRead()
  assert.equal(await h.run('run', REPO), 0)
  await rm0(path.join(h.corpusDir, SUBJECT, 'flaky.json'))
  const startedBefore = h.started.length
  assert.equal(await h.run('run', REPO, '--candidate', 'provino'), 1)
  assert.match(text(h.err), /no flaky\.json/)
  assert.equal(h.started.length, startedBefore, 'no candidate run started before the check')
})

test('--candidate is for run, takes provino only, and takes any run count', () => {
  assert.throws(
    () => command('flaky', REPO, '--candidate', 'provino'),
    /--candidate is for corpus run/,
  )
  assert.throws(() => command('run', REPO, '--candidate', 'jest'), /--candidate must be provino/)
  assert.equal(command('run', REPO, '--candidate', 'provino').runs, 1)
  assert.equal(command('run', REPO, '--candidate', 'provino', '--runs', '2').runs, 2)
  assert.throws(() => command('run', REPO, '--runs', '2'), /--runs must be at least 3/)
})

/** Removes a path the way a test needs, ignoring a missing one. */
async function rm0(target: string): Promise<void> {
  const { rm } = await import('node:fs/promises')
  await rm(target, { recursive: true, force: true })
}
