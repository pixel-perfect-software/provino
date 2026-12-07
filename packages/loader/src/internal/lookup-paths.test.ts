// `importerLookupPaths`: `require.resolve.paths(name)` under `requireResolvePaths: 'importer-relative'`.
// The lists themselves are held to Jest 30.5.2 by `resolve/require-resolve-paths`; these cases pin
// which names count as builtins (jest-runtime's `isCoreModule`: `isBuiltin(name)` and no
// name-mapper rule takes it).
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'provino'
import { importerLookupPaths } from './lookup-paths.ts'

const importer = join(tmpdir(), 'lookup-paths', 'a.test.ts')

describe('importerLookupPaths', () => {
  it('answers null for a builtin, bare or with node:', () => {
    expect(importerLookupPaths(importer, 'fs', ['node_modules'])).toBeNull()
    expect(importerLookupPaths(importer, 'node:fs', ['node_modules'])).toBeNull()
    expect(importerLookupPaths(importer, 'node:test', ['node_modules'])).toBeNull()
  })

  it('looks up a node: name Node has no module for like any other name', () => {
    const paths = importerLookupPaths(importer, 'node:nope', ['node_modules'])
    expect(Array.isArray(paths)).toBe(true)
    expect(paths).toEqual(importerLookupPaths(importer, 'some-package', ['node_modules']))
  })

  it('looks up a builtin name a mapper rule takes', () => {
    const mapped = (name: string): boolean => name === 'fs'
    const paths = importerLookupPaths(importer, 'fs', ['node_modules'], mapped)
    expect(paths).toEqual(importerLookupPaths(importer, 'some-package', ['node_modules']))
    expect(importerLookupPaths(importer, 'path', ['node_modules'], mapped)).toBeNull()
  })

  it("answers the importer's directory for a relative name", () => {
    expect(importerLookupPaths(importer, './x', ['node_modules'])).toEqual([
      join(tmpdir(), 'lookup-paths'),
    ])
  })
})
