import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, test } from 'provino'
import { envDigest } from './keyer.ts'
import { describeTransformSetup } from './setup-state.ts'
import { configFor, scratch, tools } from './test-remote.ts'

const made: { remove(): void }[] = []
afterAll(() => {
  for (const dir of made) dir.remove()
})

function project(babelConfig: string): string {
  const dir = scratch()
  made.push(dir)
  mkdirSync(join(dir.dir, 'src'))
  writeFileSync(join(dir.dir, 'package.json'), '{"name":"p","version":"1.0.0"}')
  writeFileSync(join(dir.dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n')
  writeFileSync(join(dir.dir, 'babel.config.js'), babelConfig)
  return dir.dir
}

const babel = tools['babel-jest']
const tokenOf = (root: string): string =>
  describeTransformSetup(root, configFor(babel.module, babel.options, '^.+\\.jsx?$', root)).token

describe('the state a kept transform service is taken under', () => {
  test('the same project twice is the same token', () => {
    const root = project('module.exports = { plugins: [] }')
    expect(tokenOf(root)).toBe(tokenOf(root))
  })

  test('editing the Babel config, the lockfile or the root package.json moves it', () => {
    const root = project('module.exports = { plugins: [] }')
    const first = tokenOf(root)
    writeFileSync(
      join(root, 'babel.config.js'),
      'module.exports = { plugins: [], comments: false }',
    )
    const edited = tokenOf(root)
    expect(edited).not.toBe(first)
    writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n# a new install\n')
    const locked = tokenOf(root)
    expect(locked).not.toBe(edited)
    writeFileSync(join(root, 'package.json'), '{"name":"p","version":"1.0.1"}')
    expect(tokenOf(root)).not.toBe(locked)
  })

  test('it names the environment variables the keys read, and their digest follows the values', () => {
    const root = project('module.exports = {}')
    const { envNames } = describeTransformSetup(
      root,
      configFor(babel.module, babel.options, '^.+\\.jsx?$', root),
    )
    expect(envNames).toContain('BABEL_ENV')
    expect(envNames).toEqual([...envNames].sort())
    const one = envDigest(envNames, { BABEL_ENV: 'a' })
    expect(envDigest(envNames, { BABEL_ENV: 'a' })).toBe(one)
    expect(envDigest(envNames, { BABEL_ENV: 'b' })).not.toBe(one)
    expect(envDigest(envNames, {})).not.toBe(envDigest(envNames, { BABEL_ENV: '' }))
  })
})
