// `forget` drops what the host keeps about files: the key context's reads, each rule's base and
// which rule takes which file.
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, expect, test } from 'provino'
import { createJestHost } from '../index.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

test('forget clears which rule takes a file, so a retargeted link is seen', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-forget-')))
  roots.push(root)
  put(
    join(root, 'node_modules/@swc/jest/package.json'),
    JSON.stringify({ name: '@swc/jest', version: '0.2.39' }),
  )
  put(join(root, 'node_modules/@swc/jest/index.js'), 'module.exports = {}\n')
  put(
    join(root, 'node_modules/@swc/core/package.json'),
    JSON.stringify({ name: '@swc/core', version: '1.16.22' }),
  )
  put(join(root, 'dirA/a.ts'), 'export {}\n')
  put(join(root, 'dirB/a.ts'), 'export {}\n')
  symlinkSync(join(root, 'dirA/a.ts'), join(root, 'link.ts'))
  const host = await createJestHost({
    rules: [
      {
        pattern: 'dirA/',
        transformer: { module: join(root, 'node_modules/@swc/jest/index.js'), export: 'default' },
        options: {},
      },
    ],
    ignorePatterns: [],
    config: { rootDir: root, cwd: root },
    hoistedMarkers: [],
  })
  expect(host.handles(join(root, 'link.ts'))).toBe(true)
  unlinkSync(join(root, 'link.ts'))
  symlinkSync(join(root, 'dirB/a.ts'), join(root, 'link.ts'))
  host.forget?.([join(root, 'link.ts')])
  expect(host.handles(join(root, 'link.ts'))).toBe(false)
})
