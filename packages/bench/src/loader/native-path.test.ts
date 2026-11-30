// The pure parts of `bench:loader native-path` (B29e): the corpus's shape, the pooling and the lines.
// No child process runs and nothing is timed.
import { expect, test } from 'provino'
import {
  type NativePathChild,
  nativePathLines,
  ratio,
  ratioLine,
  subjectLine,
  summarize,
} from './native-path.ts'
import { corpusFiles, libCount, libsOf, testPaths } from './native-path-corpus.ts'

const child = (
  subject: NativePathChild['subject'],
  loadMs: number[],
  checksum = 7,
): NativePathChild => ({
  subject,
  files: loadMs.length,
  loadMs,
  totalMs: loadMs.length * 10,
  checksum,
})

test('the corpus has the test files, the shared modules and a module-type manifest', () => {
  const files = corpusFiles(12)
  expect(testPaths(12).length).toBe(12)
  for (const path of testPaths(12)) expect(files.has(path)).toBe(true)
  expect([...files.keys()].filter((path) => path.startsWith('lib/')).length).toBe(libCount(12))
  expect(files.get('package.json') ?? '').toMatch(/"type":"module"/)
})

test('a test file imports three distinct shared modules that exist, and no mock', () => {
  for (const files of [10, 200]) {
    const libs = libCount(files)
    const corpus = corpusFiles(files)
    for (let index = 0; index < files; index++) {
      const used = libsOf(index, libs)
      expect(new Set(used).size).toBe(3)
      for (const lib of used) expect(corpus.has(`lib/m${lib}.ts`)).toBe(true)
    }
    for (const text of corpus.values()) expect(text).not.toMatch(/mock|provino/)
  }
})

test('a shared module imports the one before it, in chains of at most four', () => {
  const corpus = corpusFiles(40)
  expect(corpus.get('lib/m4.ts') ?? '').not.toMatch(/import /)
  expect(corpus.get('lib/m5.ts') ?? '').toMatch(/from '\.\/m4\.ts'/)
})

test('summarize pools the runs, and refuses runs that disagree', () => {
  const summary = summarize('provino', [child('provino', [10, 2, 4]), child('provino', [12, 6, 8])])
  expect(summary.perFileMedianMs).toBe(7)
  expect(summary.firstFileMedianMs).toBe(11)
  expect(summary.restPerFileMedianMs).toBe(5)
  expect(summary.runMediansMs).toEqual([4, 8])
  expect(summary.totalMedianMs).toBe(30)
  expect(() => summarize('provino', [child('provino', [1]), child('provino', [1], 8)])).toThrow(
    /disagree/,
  )
  expect(() => summarize('provino', [])).toThrow(RangeError)
})

test('the lines are labelled local and carry the ratios', () => {
  const provino = summarize('provino', [child('provino', [4, 4])])
  const strip = summarize('node-strip', [child('node-strip', [2, 2])])
  expect(JSON.parse(subjectLine(provino)).label).toBe('local')
  const line = JSON.parse(ratioLine([provino, strip]))
  expect(line.label).toBe('local')
  expect(line.nodeStrip.perFile).toBe(2)
  expect(line.nodeCached).toBeNull()
  expect(ratio(1, 0)).toBeNull()
})

test('a single file is refused: the rest of the files would have no median', async () => {
  await expect(nativePathLines({ files: 1, runs: 1, keep: false })).rejects.toThrow(RangeError)
})
