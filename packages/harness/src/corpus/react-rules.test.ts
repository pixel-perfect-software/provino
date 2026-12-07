// The react subject's committed rules: the reference results that come from Jest's own realm or the
// tree's path length (the deep-recursion error, a gated test, a spy on `window`'s getter), which the
// parity read counts as explained, and nothing else.
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'provino'
import { diffRuns } from '../diff.ts'
import { parseExclusions } from '../exclusions.ts'
import { makeFile, makeRun, makeTest } from '../test-support.ts'

const CORPUS = new URL('../../corpus/', import.meta.url)
const TODAY = '2026-12-07'

async function rules() {
  const text = await readFile(new URL('react/exclusions.json', CORPUS), 'utf8')
  return parseExclusions(text, 'react/exclusions.json', { today: TODAY })
}

const FIZZ = 'packages/react-dom/src/__tests__/ReactDOMFizzServer-test.js'
const SHELL = 'packages/react-dom/src/__tests__/ReactDOMFizzShellHydration-test.js'
const PARTIAL = 'packages/react-dom/src/__tests__/ReactDOMServerPartialHydration-test.internal.js'
const FRAME = 'packages/shared/__tests__/ReactDOMFrameScheduling-test.js'

type Status = 'passed' | 'failed'

const GROUPS = [
  [FIZZ, ['ReactDOMFizzServer', 'can recover from very deep trees to avoid stack overflow'], 1],
  [
    FIZZ,
    [
      'ReactDOMFizzServer',
      'can recover from very deep trees during resume to avoid stack overflow',
    ],
    5,
  ],
  [SHELL, ['ReactDOMFizzShellHydration', 'recovers from a large component stack during SSR'], 2],
  [
    PARTIAL,
    [
      'ReactDOMServerPartialHydration',
      '[GATED, SHOULD FAIL] renders a hidden LegacyHidden component inside a Suspense boundary',
    ],
    0,
  ],
  [FRAME, ['ReactDOMFrameScheduling', 'can import findDOMNode in Node environment'], 1],
] as const

function diff(
  ref: ReturnType<typeof makeRun>,
  cand: ReturnType<typeof makeRun>,
  exclusions: Awaited<ReturnType<typeof rules>>,
  candidateRunner: 'provino:jest' | 'jest' = 'provino:jest',
) {
  return diffRuns(
    ref,
    { ...cand, runner: candidateRunner },
    { messageMode: 'exact', compareConsole: false, compareTrace: false, exclusions },
    TODAY,
  )
}

/** Jest fails each test (0 counted assertions) and its file; Provino passes both. */
function noisy() {
  const run = (status: Status) => {
    const byFile = new Map<string, ReturnType<typeof makeTest>[]>()
    for (const [path, title, count] of GROUPS) {
      const tests = byFile.get(path) ?? []
      tests.push(
        makeTest(path, title, { status, passingAssertions: status === 'failed' ? 0 : count }),
      )
      byFile.set(path, tests)
    }
    return makeRun([...byFile].map(([path, tests]) => makeFile(path, tests, status)))
  }
  return { ref: run('failed'), cand: run('passed') }
}

describe('the react corpus rules', () => {
  it('leave every difference unexplained without them', () => {
    const { ref, cand } = noisy()
    const report = diff(ref, cand, [])
    expect(report.diffs.map((d) => d.kind).sort()).toEqual([
      ...Array(4).fill('file-status'),
      ...Array(4).fill('passing-assertions'),
      ...Array(5).fill('status'),
    ])
  })

  it('explain the thirteen differences of the five reference-noise tests, and nothing else', async () => {
    const { ref, cand } = noisy()
    const report = diff(ref, cand, await rules())
    expect(report.diffs).toEqual([])
    expect(report.excluded).toHaveLength(13)
  })

  it('keep another test of the same file that fails in Provino only', async () => {
    const other = (status: Status) =>
      makeFile(
        FIZZ,
        [makeTest(FIZZ, ['ReactDOMFizzServer', 'renders something else'], { status })],
        status,
      )
    const report = diff(makeRun([other('passed')]), makeRun([other('failed')]), await rules())
    expect(report.diffs.map((d) => d.kind)).toEqual(['file-status', 'status'])
  })

  it('keep a message difference on an excluded test', async () => {
    const failing = (message: string) =>
      makeFile(
        FRAME,
        [
          makeTest(
            FRAME,
            ['ReactDOMFrameScheduling', 'can import findDOMNode in Node environment'],
            {
              status: 'failed',
              errors: [{ message }],
            },
          ),
        ],
        'failed',
      )
    const report = diff(makeRun([failing('a')]), makeRun([failing('b')]), await rules())
    expect(report.diffs.map((d) => d.kind)).toContain('message')
  })

  it('apply to the jest against provino:jest pair only', async () => {
    const { ref, cand } = noisy()
    const report = diff(ref, cand, await rules(), 'jest')
    expect(report.diffs).toHaveLength(13)
  })
})
