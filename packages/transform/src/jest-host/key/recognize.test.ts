import { afterAll, describe, expect, test } from 'provino'
import { createKeyContext } from './context.ts'
import { inLine, recognize } from './recognize.ts'
import { makeTree, type Tree } from './test-support.ts'

const trees: Tree[] = []
afterAll(() => {
  for (const tree of trees) tree.cleanup()
})

function recognised(name: string, version: string): string | null {
  const tree = makeTree({
    [`node_modules/${name}/package.json`]: JSON.stringify({ name, version }),
    [`node_modules/${name}/dist/package.json`]: JSON.stringify({ type: 'commonjs' }),
  })
  trees.push(tree)
  const found = recognize(
    tree.path(`node_modules/${name}/dist/index.js`),
    createKeyContext({ cwd: tree.root, env: {} }),
  )
  return found?.recipe.name ?? null
}

describe('recognize', () => {
  test('the release lines whose source was read', () => {
    expect(recognised('ts-jest', '29.4.0')).toBe('ts-jest')
    expect(recognised('ts-jest', '29.4.15')).toBe('ts-jest')
    expect(recognised('babel-jest', '29.7.0')).toBe('babel-jest')
    expect(recognised('babel-jest', '30.5.2')).toBe('babel-jest')
    expect(recognised('@swc/jest', '0.2.39')).toBe('@swc/jest')
    expect(recognised('esbuild-jest', '0.5.0')).toBe('esbuild-jest')
  })

  test('another version line, a pre-release or another package is unknown', () => {
    expect(recognised('ts-jest', '29.3.9')).toBeNull()
    expect(recognised('ts-jest', '29.5.0')).toBeNull()
    expect(recognised('ts-jest', '29.4.0-beta.1')).toBeNull()
    expect(recognised('babel-jest', '30.6.0')).toBeNull()
    expect(recognised('babel-jest', '29.6.4')).toBeNull()
    expect(recognised('@swc/jest', '0.2.38')).toBeNull()
    expect(recognised('@swc/jest', '0.2.40')).toBeNull()
    expect(recognised('@swc/jest', '0.3.0')).toBeNull()
    expect(recognised('ts-jest', '29.4.16')).toBeNull()
    expect(recognised('babel-jest', '30.5.3')).toBeNull()
    expect(recognised('esbuild-jest', '0.5.1')).toBeNull()
    expect(recognised('jest-preset-angular', '14.0.0')).toBeNull()
  })

  test('inLine is half open', () => {
    const line = { from: [1, 2, 3], below: [1, 3, 0] } as const
    expect(inLine('1.2.3', line)).toBe(true)
    expect(inLine('1.2.99', line)).toBe(true)
    expect(inLine('1.3.0', line)).toBe(false)
    expect(inLine('1.2.2', line)).toBe(false)
  })
})
