// The pure parts of `bench:loader native-path` (B29e): the corpus's shape, the pooling and the lines.
// No child process runs and nothing is timed.
import assert from 'node:assert/strict'
import { test } from 'provino'
import {
  corpusFiles,
  libCount,
  libsOf,
  type NativePathChild,
  ratio,
  ratioLine,
  subjectLine,
  summarize,
  testPaths,
} from './native-path.ts'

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
  assert.equal(testPaths(12).length, 12)
  for (const path of testPaths(12)) assert.ok(files.has(path), path)
  assert.equal([...files.keys()].filter((path) => path.startsWith('lib/')).length, libCount(12))
  assert.match(files.get('package.json') ?? '', /"type":"module"/)
})

test('a test file imports three distinct shared modules that exist, and no mock', () => {
  for (const files of [10, 200]) {
    const libs = libCount(files)
    const corpus = corpusFiles(files)
    for (let index = 0; index < files; index++) {
      const used = libsOf(index, libs)
      assert.equal(new Set(used).size, 3)
      for (const lib of used) assert.ok(corpus.has(`lib/m${lib}.ts`))
    }
    for (const text of corpus.values()) assert.doesNotMatch(text, /mock|provino/)
  }
})

test('a shared module imports the one before it, in chains of at most four', () => {
  const corpus = corpusFiles(40)
  assert.doesNotMatch(corpus.get('lib/m4.ts') ?? '', /import /)
  assert.match(corpus.get('lib/m5.ts') ?? '', /from '\.\/m4\.ts'/)
})

test('summarize pools the runs, and refuses runs that disagree', () => {
  const summary = summarize('provino', [child('provino', [10, 2, 4]), child('provino', [12, 6, 8])])
  assert.equal(summary.perFileMedianMs, 7)
  assert.equal(summary.firstFileMedianMs, 11)
  assert.equal(summary.restPerFileMedianMs, 5)
  assert.deepEqual(summary.runMediansMs, [4, 8])
  assert.equal(summary.totalMedianMs, 30)
  assert.throws(
    () => summarize('provino', [child('provino', [1]), child('provino', [1], 8)]),
    /disagree/,
  )
  assert.throws(() => summarize('provino', []), RangeError)
})

test('the lines are labelled local and carry the ratios', () => {
  const provino = summarize('provino', [child('provino', [4, 4])])
  const strip = summarize('node-strip', [child('node-strip', [2, 2])])
  assert.equal(JSON.parse(subjectLine(provino)).label, 'local')
  const line = JSON.parse(ratioLine([provino, strip]))
  assert.equal(line.label, 'local')
  assert.equal(line.nodeStrip.perFile, 2)
  assert.equal(line.nodeCached, null)
  assert.equal(ratio(1, 0), null)
})
