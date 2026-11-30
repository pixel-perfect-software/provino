// The corpus of `bench:loader native-path` (B29e): pure text, imported by both subjects' children,
// so the Node child loads nothing of Provino's.

/** The shared modules the corpus's tests import: enough that a test file shares most of its graph. */
export function libCount(files: number): number {
  return Math.max(8, Math.ceil(files / 5))
}

const pad = (index: number, width = 4): string => String(index).padStart(width, '0')

/** The libs test file `index` imports: three distinct ones (`libs` is at least 8). */
export function libsOf(index: number, libs: number): readonly number[] {
  return [0, 1, 2].map((step) => (index * 5 + step * 3) % libs)
}

function libFile(index: number): string {
  // A chain of at most 4 modules: lib j imports lib j - 1 unless j is a multiple of 4.
  const chained = index % 4 !== 0
  return [
    ...(chained ? [`import { lib${index - 1} } from './m${index - 1}.ts'`] : []),
    '',
    `export interface Shape${index} {`,
    '  readonly id: number',
    '  readonly tags: readonly string[]',
    '}',
    '',
    `export const base${index}: number = ${index * 3 + 1}`,
    '',
    `export function lib${index}(x: number): number {`,
    `  const shape: Shape${index} = { id: x, tags: ['a', 'b'] }`,
    `  return shape.id + base${index} + shape.tags.length${chained ? ` + lib${index - 1}(x) % 7` : ''}`,
    '}',
    '',
    `export class Box${index}<T extends number> {`,
    '  readonly value: T',
    '  constructor(value: T) {',
    '    this.value = value',
    '  }',
    '  get double(): number {',
    '    return this.value * 2',
    '  }',
    '}',
    '',
  ].join('\n')
}

function testFile(index: number, libs: number): string {
  const used = libsOf(index, libs)
  return [
    "import { z } from 'zod'",
    "import { addDays } from 'date-fns'",
    ...used.map(
      (lib) => `import { lib${lib}, Box${lib}, type Shape${lib} } from '../lib/m${lib}.ts'`,
    ),
    '',
    'interface Case {',
    '  readonly name: string',
    '  readonly input: number',
    '}',
    '',
    'const schema = z.object({ n: z.number() })',
    `const cases: readonly Case[] = [{ name: 'first', input: ${index} }, { name: 'second', input: ${index + 1} }]`,
    `const shape: Shape${used[0]} = { id: ${index}, tags: [] }`,
    '',
    'function score(items: readonly Case[]): number {',
    '  let sum = 0',
    '  for (const item of items) {',
    '    sum += schema.parse({ n: item.input }).n',
    ...used.map((lib) => `    sum += lib${lib}(item.input) + new Box${lib}(item.input).double`),
    '  }',
    '  return sum + shape.id',
    '}',
    '',
    `export const value: number = score(cases) + addDays(new Date(0), ${index % 30}).getTime() % 1000`,
    '',
  ].join('\n')
}

/** The corpus: path relative to its root -> text. `files` test files over `libCount(files)` modules. */
export function corpusFiles(files: number): ReadonlyMap<string, string> {
  const libs = libCount(files)
  const out = new Map<string, string>()
  out.set(
    'package.json',
    `${JSON.stringify({ name: 'native-path-corpus', private: true, type: 'module' })}\n`,
  )
  for (let index = 0; index < libs; index++) out.set(`lib/m${index}.ts`, libFile(index))
  for (let index = 0; index < files; index++) {
    out.set(`tests/t${pad(index)}.test.ts`, testFile(index, libs))
  }
  return out
}

/** The test files of a corpus, as paths relative to its root, in load order. */
export function testPaths(files: number): string[] {
  return Array.from({ length: files }, (_, index) => `tests/t${pad(index)}.test.ts`)
}
