// File filters over discovered files (U2/T11.13): Jest's TestPathPatterns (jest-pattern 30.5.2).
import assert from 'node:assert/strict'
import type { FileFilter } from '@provino/types'
import { describe, it } from 'provino'
import type { DiscoveredFile } from './discover.ts'
import { resolveLocations, selectFiles } from './select.ts'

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

describe('resolveLocations', () => {
  const at = (value: string, line: number): FileFilter => ({ kind: 'pathLine', value, line })
  const paths = files.map((entry) => entry.path)

  it('gives the lines of the filters whose path resolves to the file, each once', () => {
    const lines = resolveLocations(
      paths,
      [
        at('src/Alpha.test.ts', 4),
        at('src/Alpha.test.ts', 9),
        at('src/Alpha.test.ts', 4),
        at('src/beta.test.ts', 2),
        { kind: 'substring', value: 'gamma' },
      ],
      rootDir,
    )
    assert.deepEqual(
      [...lines],
      [
        ['/project/src/Alpha.test.ts', [4, 9]],
        ['/project/src/beta.test.ts', [2]],
      ],
    )
  })

  it('resolves a relative path from the working directory', () => {
    assert.deepEqual(
      [...resolveLocations(paths, [at('Alpha.test.ts', 7)], '/project/src')],
      [['/project/src/Alpha.test.ts', [7]]],
    )
    assert.throws(() => resolveLocations(paths, [at('Alpha.test.ts', 7)], rootDir), {
      code: 'ORCH_LOCATION_FILE_NOT_FOUND',
      file: 'Alpha.test.ts',
    })
  })

  it('refuses a filter whose file the run did not find, naming it from the working directory', () => {
    assert.throws(() => resolveLocations(paths, [at('src/beta', 2)], rootDir), {
      code: 'ORCH_LOCATION_FILE_NOT_FOUND',
      file: 'src/beta',
    })
    assert.throws(
      () => resolveLocations(paths, [at('gone.test.ts', 1), at('beta.test.ts', 2)], '/project/src'),
      { file: 'gone.test.ts' },
    )
  })

  it('reads the path case-sensitively, though selectFiles folds case (Vitest does both)', () => {
    const folded: FileFilter = {
      kind: 'pathLine',
      value: 'src/alpha.test.ts',
      line: 3,
      ignoreCase: true,
    }
    assert.deepEqual(
      selectFiles(files, [folded], { rootDir, cwd: rootDir }).map((entry) => entry.relativePath),
      ['src/Alpha.test.ts'],
    )
    assert.throws(() => resolveLocations(paths, [folded], rootDir), {
      code: 'ORCH_LOCATION_FILE_NOT_FOUND',
    })
  })

  it('has nothing to say without a pathLine filter', () => {
    assert.equal(resolveLocations(paths, [{ kind: 'substring', value: 'zzz' }], rootDir).size, 0)
  })
})
