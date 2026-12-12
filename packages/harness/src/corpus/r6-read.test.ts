import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { NormalizedFile, NormalizedRun } from '@provino/types'
import { describe, expect, test } from 'provino'
import { makeFile, makeRun, makeTest } from '../test-support.ts'
import { subjectFiles, writeSubjectFlaky } from './files.ts'
import { repoPaths } from './paths.ts'
import { candidateParity, readCandidate, type SavedParity } from './r6-read.ts'
import { type RunMeta, runFile } from './run.ts'
import { makeRepo, makeRule, makeRunMeta, makeSubject, tempDir } from './test-support.ts'

const TODAY = '2026-11-15'
const SUBJECT = 'demo'

const out = (text: string) => [{ stream: 'stdout' as const, text }]

/** A file whose tests each print one line (or none, for `undefined`). */
function printing(
  file: string,
  lines: Readonly<Record<string, string | undefined>>,
  status: 'passed' | 'failed' = 'passed',
): NormalizedFile {
  return makeFile(
    file,
    Object.entries(lines).map(([title, text]) =>
      makeTest(file, [title], {
        status,
        ...(text === undefined ? {} : { console: out(text) }),
      }),
    ),
  )
}

async function read(
  reference: readonly NormalizedFile[],
  candidate: readonly NormalizedFile[],
  options: {
    flaky?: readonly string[]
    rules?: readonly ReturnType<typeof makeRule>[]
    referenceCountsAssertions?: false
  } = {},
) {
  const work = await tempDir('r6-read')
  const corpusDir = await tempDir('r6-read-corpus')
  const paths = repoPaths(work, makeRepo())
  await writeSubjectFlaky(SUBJECT, options.flaky ?? [], { workRoot: work, corpusDir })
  if (options.rules !== undefined) {
    await writeFile(
      subjectFiles(SUBJECT, corpusDir).exclusions,
      JSON.stringify({ rules: options.rules }),
    )
  }
  const put = async (file: string, run: NormalizedRun) => {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify(run))
    await writeFile(path.join(path.dirname(file), 'meta.json'), '{}')
  }
  await put(runFile(paths, SUBJECT, 1), makeRun(reference))
  await put(runFile(paths, SUBJECT, 1, 'provino'), makeRun(candidate, { runner: 'provino:jest' }))
  const result = await candidateParity(
    paths,
    {
      id: SUBJECT,
      ...(options.referenceCountsAssertions === undefined
        ? {}
        : { referenceCountsAssertions: options.referenceCountsAssertions }),
    },
    1,
    TODAY,
    corpusDir,
  )
  const saved: SavedParity = JSON.parse(await readFile(result.reportPath, 'utf8'))
  return { ...result, saved }
}

describe('a reference runner that reports no assertion counts', () => {
  const counted = (n: number) => [
    makeFile('a.test.js', [makeTest('a.test.js', ['t'], { passingAssertions: n })]),
  ]

  test('its counts are a diff by default', async () => {
    const { saved } = await read(counted(1), counted(5))
    expect(saved.diffs.map((diff) => diff.kind)).toEqual(['passing-assertions'])
  })

  test('with referenceCountsAssertions false they are not compared, and the read says how many', async () => {
    const { saved } = await read(counted(1), counted(5), { referenceCountsAssertions: false })
    expect(saved.diffs).toEqual([])
    expect(saved.assertionCountsCompared).toBe(false)
    expect(saved.counts.assertionCountsSkipped).toBe(0)
    expect(saved.counts.statusMatched).toBe(1)
  })
})

describe('the console figure of a candidate read', () => {
  test('a file with several differing tests counts once', async () => {
    const { saved, line } = await read(
      [printing('a.test.js', { x: 'one', y: 'two' })],
      [printing('a.test.js', { x: 'ONE', y: 'TWO' })],
    )
    expect(saved.console.diffs.length).toBe(2)
    expect(saved.console.compared).toBe(1)
    expect(saved.console.matched).toBe(0)
    expect(line).toContain('console 0/1 (0.0%),')
  })

  test('matched counts the compared files with no console diff', async () => {
    const { saved } = await read(
      [printing('a.test.js', { x: 'same' }), printing('b.test.js', { x: 'one', y: 'two' })],
      [printing('a.test.js', { x: 'same' }), printing('b.test.js', { x: 'ONE', y: 'TWO' })],
    )
    expect(saved.console.compared).toBe(2)
    expect(saved.console.matched).toBe(1)
  })

  test('a file with no console in either run is not compared', async () => {
    const { saved } = await read(
      [printing('a.test.js', { x: undefined }), printing('b.test.js', { x: 'one' })],
      [printing('a.test.js', { x: undefined }), printing('b.test.js', { x: 'one' })],
    )
    expect(saved.console.compared).toBe(1)
    expect(saved.console.matched).toBe(1)
  })

  test('a file whose tests are all flaky is neither compared nor matched', async () => {
    const { saved } = await read(
      [printing('a.test.js', { x: 'one' }), printing('b.test.js', { x: 'one' })],
      [printing('a.test.js', { x: 'ONE' }), printing('b.test.js', { x: 'one' })],
      { flaky: ['a.test.js::x#0'] },
    )
    expect(saved.console.compared).toBe(1)
    expect(saved.console.matched).toBe(1)
    expect(saved.console.diffs).toEqual([])
  })

  test('a file with one flaky test and one steady test is still compared', async () => {
    const { saved } = await read(
      [printing('a.test.js', { x: 'one', y: 'two' })],
      [printing('a.test.js', { x: 'one', y: 'TWO' })],
      { flaky: ['a.test.js::x#0'] },
    )
    expect(saved.console.compared).toBe(1)
    expect(saved.console.matched).toBe(0)
  })

  test('a file whose tests all have an excluded status diff is not compared', async () => {
    const { saved } = await read(
      [printing('a.test.js', { x: 'one' })],
      [printing('a.test.js', { x: 'ONE' }, 'failed')],
      { rules: [makeRule({ keyGlob: 'a.test.js::*', pair: ['jest', 'provino:jest'] })] },
    )
    expect(saved.console.compared).toBe(0)
    expect(saved.console.matched).toBe(0)
  })

  test('a file only one run has is not compared', async () => {
    const { saved } = await read(
      [printing('a.test.js', { x: 'one' }), printing('b.test.js', { x: 'one' })],
      [printing('a.test.js', { x: 'one' })],
    )
    expect(saved.console.compared).toBe(1)
    expect(saved.console.matched).toBe(1)
  })

  test('console diffs are in neither diffs nor excluded, so the status, message and snapshot figures stand', async () => {
    const { report, saved } = await read(
      [printing('a.test.js', { x: 'one' })],
      [printing('a.test.js', { x: 'ONE' })],
    )
    expect(report.diffs).toEqual([])
    expect(report.excluded).toEqual([])
    expect(saved.diffs).toEqual([])
    expect(saved.counts.statusMatched).toBe(1)
    expect(saved.console.diffs.map((diff) => diff.kind)).toEqual(['console'])
  })
})

describe('readCandidate, the R6 read of one subject', () => {
  const meta = (installKey: string, exitCode: number | null = 0): RunMeta =>
    makeRunMeta({
      subject: SUBJECT,
      runner: 'provino',
      runnerVersion: '0.1.0',
      installKey,
      exitCode,
      tests: 3,
      statuses: { passed: 2, failed: 1 },
    })
  const files = [makeFile('a.test.js', [makeTest('a.test.js', ['t'])])]

  async function setUp(options: {
    reference?: boolean
    flaky?: boolean
    candidateKey?: string
    /** The stored candidate run's exit code (`null`: a signal ended it); `absent` records none. */
    storedExit?: number | null | 'absent'
    /** The stored candidate run's meta.json text, instead of a valid one. */
    storedMeta?: string
    /** The exit code of a candidate run made now. */
    ranExit?: number
  }) {
    const work = await tempDir('r6-candidate')
    const corpusDir = await tempDir('r6-candidate-corpus')
    const repo = makeRepo()
    const paths = repoPaths(work, repo)
    if (options.flaky !== false) await writeSubjectFlaky(SUBJECT, [], { workRoot: work, corpusDir })
    const put = async (
      file: string,
      run: NormalizedRun,
      key?: string,
      exitCode: number | null | 'absent' = 0,
      text?: string,
    ) => {
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, JSON.stringify(run))
      const written: Record<string, unknown> | undefined =
        key === undefined ? undefined : { ...meta(key, exitCode === 'absent' ? 0 : exitCode) }
      if (written !== undefined && exitCode === 'absent') delete written.exitCode
      await writeFile(
        path.join(path.dirname(file), 'meta.json'),
        text ?? (written === undefined ? '{}' : JSON.stringify(written)),
      )
    }
    if (options.reference !== false) await put(runFile(paths, SUBJECT, 1), makeRun(files))
    if (options.candidateKey !== undefined) {
      await put(
        runFile(paths, SUBJECT, 1, 'provino'),
        makeRun(files, { runner: 'provino:jest' }),
        options.candidateKey,
        options.storedExit,
        options.storedMeta,
      )
    }
    const runs: number[] = []
    const read = () =>
      readCandidate(repo, makeSubject(), {
        workRoot: work,
        corpusDir,
        today: TODAY,
        candidate: { from: '/install', key: 'k1' },
        runReference: async (_repo, _subject, n, runOptions) => {
          expect(runOptions.candidate).toEqual({ from: '/install', key: 'k1' })
          runs.push(n)
          await put(
            runFile(paths, SUBJECT, n, 'provino'),
            makeRun(files, { runner: 'provino:jest' }),
            'k1',
            options.ranExit ?? 0,
          )
          return meta('k1', options.ranExit ?? 0)
        },
      })
    return { read, runs }
  }

  test('keeps a candidate run of this install and reads it against reference run 1', async () => {
    const { read, runs } = await setUp({ candidateKey: 'k1' })
    const result = await read()
    expect(runs).toEqual([])
    expect(result.ran).toBe(false)
    expect(result.report.counts.statusMatched).toBe(1)
    expect(result.report.counts.comparedTests).toBe(1)
  })

  test("says the kept run's exit code, which a timed run of the same build is held to", async () => {
    const { read, runs } = await setUp({ candidateKey: 'k1', storedExit: 1 })
    const result = await read()
    expect(runs).toEqual([])
    expect(result.exitCode).toBe(1)
  })

  test("says the kept run's test counts, total and failed", async () => {
    const { read } = await setUp({ candidateKey: 'k1', storedExit: 1 })
    const result = await read()
    expect(result.tests).toEqual({ total: 3, failed: 1 })
  })

  test('keeps a stored run a signal ended, and says its exit is null', async () => {
    const { read, runs } = await setUp({ candidateKey: 'k1', storedExit: null })
    const result = await read()
    expect(runs).toEqual([])
    expect(result.ran).toBe(false)
    expect(result.exitCode).toBeNull()
  })

  test('a malformed stored meta.json is an error, not a missing run', async () => {
    for (const storedMeta of ['{"subject":"demo"}', 'not json']) {
      const { read, runs } = await setUp({ candidateKey: 'k1', storedMeta })
      await expect(read()).rejects.toMatchObject({ code: 'HARNESS_RESULT_INVALID' })
      expect(runs).toEqual([])
    }
  })

  test('runs the candidate again when its stored run records no exit code, and says the new one', async () => {
    const { read, runs } = await setUp({ candidateKey: 'k1', storedExit: 'absent', ranExit: 1 })
    const result = await read()
    expect(runs).toEqual([1])
    expect(result.ran).toBe(true)
    expect(result.exitCode).toBe(1)
  })

  test('runs the candidate again when its run is from another install or missing', async () => {
    for (const candidateKey of ['k0', undefined]) {
      const { read, runs } = await setUp(candidateKey === undefined ? {} : { candidateKey })
      const result = await read()
      expect(runs).toEqual([1])
      expect(result.ran).toBe(true)
    }
  })

  test('a missing reference run or flaky list fails before any candidate run', async () => {
    for (const missing of [{ reference: false }, { flaky: false }]) {
      const { read, runs } = await setUp(missing)
      await expect(read()).rejects.toMatchObject({ code: 'HARNESS_CORPUS_GATE_INPUT' })
      expect(runs).toEqual([])
    }
  })
})
