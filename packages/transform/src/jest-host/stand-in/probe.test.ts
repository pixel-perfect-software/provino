import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'provino'
import { createKeyContext } from '../key/context.ts'
import { createGuardProbe } from './probe.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function probeOver(files: Readonly<Record<string, string>>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-probe-')))
  roots.push(root)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return createGuardProbe(createKeyContext({ cwd: root }), join(root, 'a.ts'))
}

describe('what a relative import names', () => {
  it('reads classes, interfaces, enums and aliases, exported or not', () => {
    const probe = probeOver({
      'm.ts': [
        'export class C {}',
        'export interface I {}',
        'export enum E { A }',
        'export type T = string',
        'declare class D {}',
        'export { D }',
      ].join('\n'),
    })
    expect(probe.classify('./m', 'C')).toBe('class')
    expect(probe.classify('./m', 'I')).toBe('interface')
    expect(probe.classify('./m', 'E')).toBe('enum')
    expect(probe.classify('./m', 'T')).toBe('alias')
    expect(probe.classify('./m', 'D')).toBe('class')
    expect(probe.classify('./m', 'Missing')).toBe('unknown')
  })

  it('lets an enum or alias decide when a name merges, and finds a default class', () => {
    const probe = probeOver({
      'm.ts': 'export interface X {}\nexport enum X { A }\n',
      'd.ts': 'export default class {}\n',
    })
    expect(probe.classify('./m', 'X')).toBe('enum')
    expect(probe.classify('./d', 'default')).toBe('class')
  })

  it('follows one export-from, with a rename, and no further', () => {
    const probe = probeOver({
      'index.ts': "export { C as Renamed } from './c'\nexport { Deep } from './mid'\n",
      'c.ts': 'export class C {}\n',
      'mid.ts': "export { Deep } from './deep'\n",
      'deep.ts': 'export class Deep {}\n',
    })
    expect(probe.classify('.', 'Renamed')).toBe('class')
    expect(probe.classify('.', 'Deep')).toBe('unknown')
  })

  it('reads a module by its .js specifier and an unreadable one as unknown', () => {
    const probe = probeOver({ 'm.ts': 'export class C {}\n', 'bad.ts': 'export class {{{' })
    expect(probe.classify('./m.js', 'C')).toBe('class')
    expect(probe.classify('./bad', 'C')).toBe('unknown')
    expect(probe.classify('./nowhere', 'C')).toBe('unknown')
  })
})

describe('a specifier with only a declaration file', () => {
  it('is declaration-only when no source file sits beside the .d.ts', () => {
    const probe = probeOver({
      'only.d.ts': 'export declare const x: number\n',
      'both.d.ts': 'export declare const y: number\n',
      'both.js': 'exports.y = 1\n',
      'dir/index.d.ts': 'export {}\n',
      'src.ts': 'export {}\n',
    })
    expect(probe.declarationOnly('./only')).toBe(true)
    expect(probe.declarationOnly('./dir')).toBe(true)
    expect(probe.declarationOnly('./both')).toBe(false)
    expect(probe.declarationOnly('./src')).toBe(false)
    expect(probe.declarationOnly('./nothing')).toBe(false)
  })
})
