// The committed lockfile of a repository that commits none: where it is, and what makes it stale.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'provino'
import { HarnessError } from '../errors.ts'
import {
  checkCommittedLockfile,
  committedLockfile,
  readSubjectInputs,
  writeSubjectFlaky,
} from './files.ts'
import { makeRepo, tempDir, writeTree } from './test-support.ts'

const TEXT = '{"lockfileVersion":3}'
const SHA = createHash('sha256').update(TEXT).digest('hex')

function overlayRepo(
  overlay: { before: string; sha256: string } = { before: '2026-10-30T00:00:00Z', sha256: SHA },
) {
  return makeRepo({
    install: { name: 'npm', version: '11.19.1', lockfile: 'package-lock.json', overlay },
  })
}

function refused(match: RegExp) {
  return (error: unknown) =>
    error instanceof HarnessError &&
    error.code === 'HARNESS_CORPUS_MANIFEST_INVALID' &&
    match.test(error.message) &&
    /corpus lock demo/.test(error.message)
}

test('only a repository with an overlay has a committed lockfile, named by install.lockfile', () => {
  assert.equal(committedLockfile(makeRepo(), '/c'), undefined)
  assert.equal(
    committedLockfile(
      makeRepo({ install: { name: 'npm', version: '11.19.1', lockfile: 'package-lock.json' } }),
      '/c',
    ),
    undefined,
  )
  assert.equal(committedLockfile(overlayRepo(), '/c'), '/c/demo/package-lock.json')
})

test('the committed file must be there, be the one the manifest hashes, and be for the pinned commit date', async () => {
  const dir = await tempDir('files-lock')
  assert.equal(await checkCommittedLockfile(makeRepo(), dir), undefined)
  await assert.rejects(checkCommittedLockfile(overlayRepo(), dir), refused(/not there/))
  await writeTree(dir, { 'demo/package-lock.json': TEXT })
  assert.equal(await checkCommittedLockfile(overlayRepo(), dir), `${dir}/demo/package-lock.json`)
  await writeTree(dir, { 'demo/package-lock.json': `${TEXT} ` })
  await assert.rejects(checkCommittedLockfile(overlayRepo(), dir), refused(/sha256/))
  await writeTree(dir, { 'demo/package-lock.json': TEXT })
  await assert.rejects(
    checkCommittedLockfile(overlayRepo({ before: '2026-09-01T00:00:00Z', sha256: SHA }), dir),
    refused(/commit date/),
  )
})

test('readSubjectInputs compares assertion counts unless the subject says its reference reports none', async () => {
  const work = await tempDir('inputs-work')
  const corpusDir = await tempDir('inputs-corpus')
  await writeSubjectFlaky('demo', [], { workRoot: work, corpusDir })
  const counted = await readSubjectInputs({ id: 'demo' }, '2026-12-05', corpusDir)
  assert.equal(counted.compareAssertionCounts, true)
  const without = await readSubjectInputs(
    { id: 'demo', referenceCountsAssertions: false },
    '2026-12-05',
    corpusDir,
  )
  assert.equal(without.compareAssertionCounts, false)
})
