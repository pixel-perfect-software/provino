// The jest subject's committed rules: the three known differences against a Provino run that the
// parity read counts as explained (concurrent passing-assertion counts, the collectHandles file,
// a title that holds a generated date or seed) and nothing else.
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'provino'
import { diffRuns } from '../diff.ts'
import { parseExclusions } from '../exclusions.ts'
import { makeFile, makeRun, makeTest } from '../test-support.ts'
import { parseCorpusManifest } from './manifest.ts'
import { applyTitleMasks, MASKED } from './title-masks.ts'

const CORPUS = new URL('../../corpus/', import.meta.url)
const TODAY = '2026-12-06'

async function rules() {
  const text = await readFile(new URL('jest/exclusions.json', CORPUS), 'utf8')
  return parseExclusions(text, 'jest/exclusions.json', { today: TODAY })
}

async function masks() {
  const manifest = parseCorpusManifest(
    await readFile(new URL('manifest.json', CORPUS), 'utf8'),
    'manifest.json',
  )
  const subject = manifest.repos.find((r) => r.id === 'jest')?.subjects.find((s) => s.id === 'jest')
  return subject?.titleMasks ?? []
}

const EACH = 'packages/jest-each/src/__tests__/index.test.ts'
const JASMINE = 'packages/jest-jasmine2/src/__tests__/concurrent.test.ts'
const HANDLES = 'packages/jest-core/src/__tests__/collectHandles.test.js'
const PRIMITIVE = 'packages/jest-get-type/src/__tests__/isPrimitive.test.ts'

function diff(
  ref: ReturnType<typeof makeRun>,
  cand: ReturnType<typeof makeRun>,
  exclusions: Awaited<ReturnType<typeof rules>>,
) {
  return diffRuns(
    ref,
    { ...cand, runner: 'provino:jest' },
    { messageMode: 'exact', compareConsole: false, compareTrace: false, exclusions },
    TODAY,
  )
}

describe('the jest corpus rules', () => {
  it('count a concurrent test group whose passing assertions Jest gives to the first test', async () => {
    const each = (counts: number[]) =>
      makeFile(
        EACH,
        counts.map((n, i) =>
          makeTest(EACH, ['concurrent', '.add', `returns the result of adding ${i}`], {
            passingAssertions: n,
          }),
        ),
      )
    const jasmine = (counts: number[]) =>
      makeFile(
        JASMINE,
        counts.map((n, i) =>
          makeTest(JASMINE, ['concurrent', 'should add 1 to number'], {
            dupIndex: i,
            passingAssertions: n,
          }),
        ),
      )
    const ref = makeRun([each([3, 0, 0]), jasmine([3, 0, 0])])
    const cand = makeRun([each([1, 1, 1]), jasmine([1, 1, 1])])
    expect(diff(ref, cand, []).diffs.map((d) => d.kind)).toEqual(
      Array(6).fill('passing-assertions'),
    )
    const report = diff(ref, cand, await rules())
    expect(report.diffs).toEqual([])
    expect(report.excluded).toHaveLength(6)
  })

  it('leave a count difference in any other test as a diff', async () => {
    const test = (n: number) =>
      makeFile('a.test.js', [makeTest('a.test.js', ['concurrent', 'x'], { passingAssertions: n })])
    const report = diff(makeRun([test(2)]), makeRun([test(1)]), await rules())
    expect(report.diffs.map((d) => d.kind)).toEqual(['passing-assertions'])
  })

  it('count the collectHandles file as explained, status and counts alike', async () => {
    const file = (status: 'passed' | 'failed', n: number) =>
      makeFile(
        HANDLES,
        [
          makeTest(HANDLES, ['collectHandles', 'should collect Timeout'], {
            status,
            passingAssertions: n,
          }),
        ],
        status,
      )
    const report = diff(makeRun([file('passed', 1)]), makeRun([file('failed', 0)]), await rules())
    expect(report.diffs).toEqual([])
    expect(report.excluded.map((d) => d.kind).sort()).toEqual([
      'file-status',
      'passing-assertions',
      'status',
    ])
  })

  it('keep another collectHandles test that fails in Provino only', async () => {
    const file = (status: 'passed' | 'failed') =>
      makeFile(
        HANDLES,
        [makeTest(HANDLES, ['collectHandles', 'should collect nothing else'], { status })],
        status,
      )
    const report = diff(makeRun([file('passed')]), makeRun([file('failed')]), await rules())
    expect(report.diffs.map((d) => d.kind)).toContain('status')
  })

  it('keep another core test that fails in Provino only', async () => {
    const file = (status: 'passed' | 'failed') =>
      makeFile('packages/jest-core/src/__tests__/other.test.js', [
        makeTest('packages/jest-core/src/__tests__/other.test.js', ['t'], { status }),
      ])
    const report = diff(makeRun([file('passed')]), makeRun([file('failed')]), await rules())
    expect(report.diffs.map((d) => d.kind)).toContain('status')
  })

  it('count the colour-support file as explained, status and counts alike', async () => {
    const FORK = 'packages/jest-worker/src/workers/__tests__/ChildProcessWorker.test.ts'
    const title = 'passes fork options down to child_process.fork, adding the defaults'
    const file = (status: 'passed' | 'failed', n: number) =>
      makeFile(FORK, [makeTest(FORK, [title], { status, passingAssertions: n })], status)
    const report = diff(makeRun([file('passed', 3)]), makeRun([file('failed', 1)]), await rules())
    expect(report.diffs).toEqual([])
    expect(report.excluded.map((d) => d.kind).sort()).toEqual([
      'file-status',
      'passing-assertions',
      'status',
    ])
  })

  it('mask the date in the isPrimitive title, so both runs name the same test', async () => {
    const title = (date: string) => [
      '.isPrimitive()',
      `returns false when given non primitive value of: "${date}"`,
    ]
    const run = (date: string) => makeRun([makeFile(PRIMITIVE, [makeTest(PRIMITIVE, title(date))])])
    const mask = (await masks()).filter((m) => m.file === PRIMITIVE)
    const ref = applyTitleMasks(run('2026-12-05T15:55:16.814Z'), mask)
    const cand = applyTitleMasks(run('2026-12-06T21:22:17.172Z'), mask)
    expect(ref.unused).toEqual([])
    expect(ref.run.files[0]?.tests[0]?.id.path[1]).toBe(
      `returns false when given non primitive value of: "${MASKED}"`,
    )
    expect(diff(ref.run, cand.run, []).diffs).toEqual([])
  })

  it('mask the seed in the property-test titles of the five files that carry one', async () => {
    const files = [
      'packages/diff-sequences/src/__tests__/index.property.test.ts',
      ...['toStrictEqual', 'toContain', 'toContainEqual', 'toEqual'].map(
        (name) => `packages/expect/src/__tests__/matchers-${name}.property.test.ts`,
      ),
    ]
    const run = (seed: string) =>
      makeRun(files.map((f) => makeFile(f, [makeTest(f, [`should hold (with seed=${seed})`])])))
    const mask = (await masks()).filter((m) => files.includes(m.file))
    const ref = applyTitleMasks(run('-1055882062'), mask)
    const cand = applyTitleMasks(run('1254539603'), mask)
    expect(ref.unused).toEqual([])
    expect(ref.run.files.map((f) => f.tests[0]?.id.path[0])).toEqual(
      files.map(() => `should hold (with seed=${MASKED})`),
    )
    expect(diff(ref.run, cand.run, []).diffs).toEqual([])
  })
})
