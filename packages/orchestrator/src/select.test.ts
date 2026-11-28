// File filters over discovered files (U2/T11.13): Jest's TestPathPatterns (jest-pattern 30.5.2).
import assert from 'node:assert/strict'
import type { FileFilter } from '@provino/types'
import { describe, it } from 'provino'
import type { DiscoveredFile } from './discover.ts'
import { locationsOf, missingLocationFile, selectFiles } from './select.ts'

const rootDir = '/project'
const file = (relativePath: string): DiscoveredFile => ({
  path: `${rootDir}/${relativePath}`,
  relativePath,
  sizeBytes: 1,
})
const files = [file('src/Alpha.test.ts'), file('src/beta.test.ts'), file('lib/gamma.test.ts')]
const regex = (value: string): FileFilter => ({ kind: 'regex', value })
const keep = (filters: FileFilter[], cwd = rootDir): string[] =>
  selectFiles(files, filters, { rootDir, cwd }).map((entry) => entry.relativePath)

describe('selectFiles', () => {
  it('keeps every file when there is no filter', () => {
    assert.deepEqual(
      keep([]),
      files.map((entry) => entry.relativePath),
    )
  })

  it('keeps the files any regular expression matches, without regard to case', () => {
    assert.deepEqual(keep([regex('alpha')]), ['src/Alpha.test.ts'])
    assert.deepEqual(keep([regex('beta'), regex('^lib/')]), [
      'src/beta.test.ts',
      'lib/gamma.test.ts',
    ])
    assert.deepEqual(keep([regex('nothing')]), [])
  })

  it('tests a pattern on the absolute path too, and anchors "./" to the root', () => {
    assert.deepEqual(keep([regex('/project/src/')]), ['src/Alpha.test.ts', 'src/beta.test.ts'])
    assert.deepEqual(keep([regex('./src/beta')]), ['src/beta.test.ts'])
    assert.deepEqual(keep([regex('./beta')]), [])
  })

  it('keeps the file at each exact path, resolved against cwd, and then ignores the patterns', () => {
    const exact: FileFilter = { kind: 'path', value: 'src/beta.test.ts' }
    assert.deepEqual(keep([exact, regex('gamma')]), ['src/beta.test.ts'])
    assert.deepEqual(keep([{ kind: 'path', value: 'beta.test.ts' }], '/project/src'), [
      'src/beta.test.ts',
    ])
    assert.deepEqual(keep([{ kind: 'path', value: '/project/lib/gamma.test.ts' }]), [
      'lib/gamma.test.ts',
    ])
  })

  it('rejects a pattern that is not a regular expression', () => {
    assert.throws(() => keep([regex('(')]), { code: 'ORCH_BAD_PATTERN' })
  })

  it('selects the files a file:line filter names as a substring filter does (Vitest globs its path part alike)', () => {
    const at = (value: string, line = 3): FileFilter => ({
      kind: 'pathLine',
      value,
      line,
      ignoreCase: true,
    })
    assert.deepEqual(keep([at('src/alpha.test.ts')]), ['src/Alpha.test.ts'])
    assert.deepEqual(keep([at('beta'), regex('gamma')]), ['src/beta.test.ts', 'lib/gamma.test.ts'])
  })

  it('keeps the files whose path from the root holds a substring, never the root itself', () => {
    const substring = (value: string, ignoreCase?: true): FileFilter => ({
      kind: 'substring',
      value,
      ...(ignoreCase === undefined ? {} : { ignoreCase }),
    })
    // `/project` is the root's own name: no file is kept for it.
    assert.deepEqual(keep([substring('project')]), [])
    assert.deepEqual(keep([substring('src/')]), ['src/Alpha.test.ts', 'src/beta.test.ts'])
    assert.deepEqual(keep([substring('alpha')]), [])
    assert.deepEqual(keep([substring('alpha', true)]), ['src/Alpha.test.ts'])
    assert.deepEqual(keep([substring('BETA', true), regex('gamma')]), [
      'src/beta.test.ts',
      'lib/gamma.test.ts',
    ])
    // An absolute filter keeps the files below it; a relative one is also read from `cwd`.
    assert.deepEqual(keep([substring('/project/lib')]), ['lib/gamma.test.ts'])
    assert.deepEqual(keep([substring('gamma.test.ts')], '/project/lib'), ['lib/gamma.test.ts'])
    // A trailing slash stays: `src/` is the directory, not every path that starts with `src`.
    const withSibling = [...files, file('srcx/b.test.ts')]
    const kept = (value: string): string[] =>
      selectFiles(withSibling, [substring(value)], { rootDir, cwd: rootDir }).map(
        (entry) => entry.relativePath,
      )
    assert.deepEqual(kept('src/'), ['src/Alpha.test.ts', 'src/beta.test.ts'])
    assert.deepEqual(kept('src'), ['src/Alpha.test.ts', 'src/beta.test.ts', 'srcx/b.test.ts'])
  })
})

describe('locations', () => {
  const at = (value: string, line: number): FileFilter => ({ kind: 'pathLine', value, line })
  const filters = [
    at('src/Alpha.test.ts', 4),
    at('src/Alpha.test.ts', 9),
    at('src/Alpha.test.ts', 4),
    at('src/beta', 2),
    { kind: 'substring', value: 'gamma' },
  ] satisfies FileFilter[]

  it('locationsOf gives the lines of the filters whose path resolves to the file, each once', () => {
    assert.deepEqual(locationsOf('/project/src/Alpha.test.ts', filters, rootDir), [4, 9])
    // A substring of the file's path names no file: only the whole path counts (`groupFilters`).
    assert.deepEqual(locationsOf('/project/src/beta.test.ts', filters, rootDir), [])
    assert.deepEqual(locationsOf('/project/lib/gamma.test.ts', filters, rootDir), [])
  })

  it('locationsOf resolves a relative path from the working directory', () => {
    assert.deepEqual(
      locationsOf('/project/src/Alpha.test.ts', [at('Alpha.test.ts', 7)], '/project/src'),
      [7],
    )
    assert.deepEqual(
      locationsOf('/project/src/Alpha.test.ts', [at('Alpha.test.ts', 7)], rootDir),
      [],
    )
  })

  it('missingLocationFile names the first filter whose file the run did not find, from the working directory', () => {
    const found = new Set(files.map((entry) => entry.path))
    assert.equal(missingLocationFile(found, [at('src/Alpha.test.ts', 1)], rootDir), undefined)
    assert.equal(missingLocationFile(found, [at('src/beta', 2)], rootDir), 'src/beta')
    assert.equal(
      missingLocationFile(found, [at('gone.test.ts', 1), at('src/beta', 2)], '/project/src'),
      'gone.test.ts',
    )
    // A plain filter is never missing.
    assert.equal(
      missingLocationFile(found, [{ kind: 'substring', value: 'zzz' }], rootDir),
      undefined,
    )
  })
})
