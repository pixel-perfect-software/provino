import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it, test } from 'provino'
import { createKeyContext } from '../key/context.ts'
import type { TsconfigInfo } from '../key/tsconfig-chain.ts'
import { createGuardProbe } from './probe.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function treeOf(files: Readonly<Record<string, string>>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-probe-')))
  roots.push(root)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}

function probeOver(files: Readonly<Record<string, string>>, tsconfig: TsconfigInfo | null = null) {
  const root = treeOf(files)
  return createGuardProbe(createKeyContext({ cwd: root }), join(root, 'a.ts'), tsconfig)
}

function configOf(root: string, compilerOptions: Record<string, unknown>): TsconfigInfo {
  return {
    path: null,
    configDir: root,
    compilerOptions,
    pathsBase: root,
    baseUrl: typeof compilerOptions.baseUrl === 'string' ? root : null,
  }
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

describe('const enums, and interfaces that share a name with a value', () => {
  test('a const enum is its own kind, declared or not', () => {
    const probe = probeOver({
      'm.ts': 'export const enum C { A }\nexport declare const enum D { A }\nexport enum E { A }',
    })
    expect(probe.classify('./m', 'C')).toBe('const-enum')
    expect(probe.classify('./m', 'D')).toBe('const-enum')
    expect(probe.classify('./m', 'E')).toBe('enum')
  })

  test('an interface beside a variable or function of its name is unknown, a class beside it is a class', () => {
    const probe = probeOver({
      'm.ts': [
        'export interface V {}',
        'export const V = 1',
        'export interface F {}',
        'export function F() {}',
        'export interface K {}',
        'export class K {}',
        'export interface Only {}',
      ].join('\n'),
    })
    expect(probe.classify('./m', 'V')).toBe('unknown')
    expect(probe.classify('./m', 'F')).toBe('unknown')
    expect(probe.classify('./m', 'K')).toBe('class')
    expect(probe.classify('./m', 'Only')).toBe('interface')
  })
})

describe('resolution is the cache key import closure', () => {
  test('moduleSuffixes pick the suffixed file first, as TypeScript does', () => {
    const root = treeOf({ 'm.ios.ts': 'export class C {}', 'm.ts': 'export interface C {}' })
    const probe = (suffixes: string[]) =>
      createGuardProbe(
        createKeyContext({ cwd: root }),
        join(root, 'a.ts'),
        configOf(root, { moduleSuffixes: suffixes }),
      )
    expect(probe(['.ios', '']).classify('./m', 'C')).toBe('class')
    expect(probe(['']).classify('./m', 'C')).toBe('interface')
    expect(probe(['.android', '']).classify('./m', 'C')).toBe('interface')
  })

  test('a bare specifier a paths pattern names is a project file; a package is not', () => {
    const root = treeOf({ 'lib/k.ts': 'export class K {}', 'lib/e.d.ts': 'export {}' })
    const config = configOf(root, { baseUrl: '.', paths: { '@app/*': ['lib/*'] } })
    const probe = createGuardProbe(createKeyContext({ cwd: root }), join(root, 'a.ts'), config)
    expect(probe.project('./x')).toBe(true)
    expect(probe.project('@app/k')).toBe(true)
    expect(probe.project('@app/missing')).toBe(true)
    expect(probe.project('left-pad')).toBe(false)
    expect(probe.classify('@app/k', 'K')).toBe('class')
    expect(probe.classify('@app/missing', 'K')).toBe('unknown')
    expect(probe.declarationOnly('@app/e')).toBe(true)
  })

  test('with no paths a bare specifier is not a project file', () => {
    expect(probeOver({ 'k.ts': 'export class K {}' }).project('k')).toBe(false)
  })
})

describe('the reads a file key rests on', () => {
  const source = "import { C } from './m'\nimport 'pkg'\nexport class A {}\n"

  function readsOf(root: string, text = source): string {
    return createGuardProbe(createKeyContext({ cwd: root }), join(root, 'a.ts')).reads(text)
  }

  test('adding a source file beside a declaration file changes them, and so does removing it', () => {
    const root = treeOf({ 'm.d.ts': 'export declare class C {}' })
    const declarationOnly = readsOf(root)
    writeFileSync(join(root, 'm.ts'), 'export class C {}')
    const both = readsOf(root)
    expect(both).not.toBe(declarationOnly)
    rmSync(join(root, 'm.ts'))
    expect(readsOf(root)).toBe(declarationOnly)
  })

  test('what an import declares changes them, and an export-from hop is read', () => {
    const root = treeOf({
      'm.ts': "export { C } from './c'",
      'c.ts': 'export class C {}',
    })
    const before = readsOf(root)
    writeFileSync(join(root, 'c.ts'), 'export enum C { A }')
    expect(readsOf(root)).not.toBe(before)
    writeFileSync(join(root, 'c.ts'), 'export class C {}')
    expect(readsOf(root)).toBe(before)
  })

  test('a file nobody imports from the project changes nothing', () => {
    const root = treeOf({ 'm.ts': 'export class C {}' })
    const before = readsOf(root)
    writeFileSync(join(root, 'other.ts'), 'export const z = 1')
    expect(readsOf(root)).toBe(before)
  })
})
