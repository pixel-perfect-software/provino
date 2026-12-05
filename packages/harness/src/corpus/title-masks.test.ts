// Title masks (the manifest's `titleMasks`): a title with a generated value reads the same in every
// run once masked, `dupIndex` is counted again, and a mask that matches nothing is an error.
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'provino'
import { makeFile, makeRun, makeTest } from '../test-support.ts'
import { flakyList } from './flaky.ts'
import type { TitleMask } from './manifest.ts'
import { selfDiff } from './self-diff.ts'
import { tempDir } from './test-support.ts'
import { applyTitleMasks, MASKED, readSubjectRun, unusedMaskText } from './title-masks.ts'

const FILE = 'src/hash.test.js'
const MASK: TitleMask = { file: FILE, pattern: '(?<=fuzzy )\\[[0-9,]*\\]' }

/** A run whose fuzzy tests have random titles, beside one steady test per file. */
function runWith(numbers: readonly string[]) {
  return makeRun([
    makeFile(
      FILE,
      numbers.map((n) => makeTest(FILE, ['hash', `fuzzy [${n}] should work`])),
    ),
    makeFile('src/other.test.js', [makeTest('src/other.test.js', ['fuzzy [1,2] other'])]),
  ])
}

describe('applyTitleMasks', () => {
  it('masks every match in each title of the file, and recounts dupIndex in listed order', () => {
    const { run, unused } = applyTitleMasks(runWith(['1,2', '3', '4,5,6']), [MASK])
    expect(unused).toEqual([])
    const tests = run.files[0]?.tests ?? []
    expect(tests.map((t) => t.id.path)).toEqual(
      Array.from({ length: 3 }, () => ['hash', `fuzzy ${MASKED} should work`]),
    )
    expect(tests.map((t) => t.id.dupIndex)).toEqual([0, 1, 2])
  })

  it('leaves other files, and a run with no masks, as they were', () => {
    const input = runWith(['1'])
    expect(applyTitleMasks(input, [MASK]).run.files[1]).toBe(input.files[1])
    expect(applyTitleMasks(input, undefined).run).toBe(input)
  })

  it('treats a zero-width match as neither a replacement nor a use', () => {
    const zero: TitleMask = { file: FILE, pattern: '(?<=fuzzy )' }
    const input = runWith(['1', '2'])
    const { run, unused } = applyTitleMasks(input, [zero])
    expect(unused).toEqual([zero])
    expect(run.files[0]?.tests.map((t) => t.id.path)).toEqual(
      input.files[0]?.tests.map((t) => t.id.path),
    )
  })

  it('reports a mask that matches no title', () => {
    const dead: TitleMask = { file: FILE, pattern: 'nothing here' }
    const { unused } = applyTitleMasks(runWith(['1']), [MASK, dead])
    expect(unused).toEqual([dead])
    expect(unusedMaskText('demo', unused)).toContain('demo: titleMasks entry for src/hash.test.js')
  })
})

describe('a run pair with random titles', () => {
  const runs = (masks: readonly TitleMask[]) =>
    [runWith(['11,12', '13']), runWith(['21', '22,23']), runWith(['31', '32'])].map(
      (run) => applyTitleMasks(run, masks).run,
    )
  const diff = (masks: readonly TitleMask[]) => {
    const list = runs(masks)
    const keys = flakyList(list).keys
    return {
      keys,
      result: selfDiff(list, {
        exclusions: [],
        flaky: keys,
        flakyAssertionCounts: [],
        flakyMessages: [],
        flakyConsole: {},
        today: '2026-12-05',
        numbers: [1, 2, 3],
      }),
    }
  }

  it('lists the random tests as flaky and exceeds the excluded cap without the mask', () => {
    const { keys, result } = diff([])
    expect(keys.length).toBeGreaterThan(0)
    expect(result.pairs.some((pair) => pair.report.counts.excluded > 0)).toBe(true)
  })

  it('has no flaky key and excludes nothing with the mask', () => {
    const { keys, result } = diff([MASK])
    expect(keys).toEqual([])
    for (const pair of result.pairs) {
      expect(pair.report.counts.excluded).toBe(0)
      expect(pair.report.diffs).toEqual([])
    }
  })
})

describe('readSubjectRun', () => {
  it('reads a stored run with the subject masks applied, naming an unused mask', async () => {
    const dir = await tempDir('masks')
    const file = path.join(dir, 'run.json')
    await writeFile(file, JSON.stringify(runWith(['1,2', '3'])))
    const read = await readSubjectRun(file, { titleMasks: [MASK] })
    expect(read.run.files[0]?.tests[1]?.id).toEqual({
      file: FILE,
      path: ['hash', `fuzzy ${MASKED} should work`],
      dupIndex: 1,
    })
    const dead: TitleMask = { file: FILE, pattern: 'zzz' }
    expect((await readSubjectRun(file, { titleMasks: [dead] })).unused).toEqual([dead])
  })
})
