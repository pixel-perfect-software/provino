import { describe, expect, test } from 'provino'
import { readTsJestMode, type TsJestModeResult } from './opt-out.ts'

function files(tree: Readonly<Record<string, string>>): (path: string) => string | null {
  return (path) => tree[path] ?? null
}

describe('readTsJestMode', () => {
  test('a project with no package.json runs the native path', () => {
    expect(readTsJestMode('/work/app', files({}))).toEqual({
      ok: true,
      mode: 'native',
      source: null,
    })
  })

  test('a package.json without the key runs the native path', () => {
    const result = readTsJestMode('/work/app', files({ '/work/app/package.json': '{"name":"a"}' }))
    expect(result).toEqual({ ok: true, mode: 'native', source: '/work/app/package.json' })
  })

  test('"run" asks for ts-jest and "native" is the default spelled out', () => {
    const run = readTsJestMode(
      '/work/app',
      files({ '/work/app/package.json': '{"provino":{"tsJest":"run"}}' }),
    )
    expect(run).toEqual({ ok: true, mode: 'run', source: '/work/app/package.json' })
    const native = readTsJestMode(
      '/work/app',
      files({ '/work/app/package.json': '{"provino":{"tsJest":"native"}}' }),
    )
    expect(native).toEqual({ ok: true, mode: 'native', source: '/work/app/package.json' })
  })

  test('the nearest package.json at or above rootDir decides, and a nearer one without the key wins', () => {
    const read = files({
      '/work/package.json': '{"provino":{"tsJest":"run"}}',
      '/work/app/package.json': '{"name":"app"}',
    })
    expect(readTsJestMode('/work/app/src', read)).toEqual({
      ok: true,
      mode: 'native',
      source: '/work/app/package.json',
    })
    expect(readTsJestMode('/work/other', read)).toEqual({
      ok: true,
      mode: 'run',
      source: '/work/package.json',
    })
  })

  test('another value for tsJest is an error naming the file and the key', () => {
    const result = readTsJestMode(
      '/work/app',
      files({ '/work/app/package.json': '{"provino":{"tsJest":"always"}}' }),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.path).toBe('/work/app/package.json')
    expect(result.message).toContain('"provino": { "tsJest"')
    expect(result.message).toContain('"always"')
  })

  test('a provino key that is not an object, and a tsJest that is not a string, are errors', () => {
    for (const text of ['{"provino":"run"}', '{"provino":null}', '{"provino":{"tsJest":true}}']) {
      const result = readTsJestMode('/work/app', files({ '/work/app/package.json': text }))
      expect(result.ok).toBe(false)
    }
  })

  test("other keys under provino are none of this key's business", () => {
    const result = readTsJestMode(
      '/work/app',
      files({ '/work/app/package.json': '{"provino":{"other":1}}' }),
    )
    expect(result).toEqual({ ok: true, mode: 'native', source: '/work/app/package.json' })
  })

  test('a package.json that is not JSON is left to whoever reads it, and counts as no key', () => {
    const result: TsJestModeResult = readTsJestMode(
      '/work/app',
      files({ '/work/app/package.json': '{ not json' }),
    )
    expect(result).toEqual({ ok: true, mode: 'native', source: '/work/app/package.json' })
  })
})
