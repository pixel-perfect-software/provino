// D279: under `mapped-name` an awaiting caller's frame is laid out as `@jest/source-map`'s
// `callSiteToString` lays it out (no `async `); `engine` keeps V8's.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { neutralPolicy } from '@provino/policy'
import type { SerializedLoaderConfig } from '@provino/types'
import { afterAll, expect, test } from 'provino'
import { createProjectLoader } from './project.ts'
import { installSourceMappedStacks } from './stacks.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const CONFIG: SerializedLoaderConfig = {
  hoist: null,
  moduleScope: [],
  extensions: ['.ts', '.js', '.cjs', '.json'],
  conditions: ['node'],
  tsconfig: false,
  mappers: [],
  typescript: 'oxc',
}

const LINES = [
  'async function inner(): Promise<never> {',
  '  await Promise.resolve()',
  "  throw new Error('inner')",
  '}',
  '',
  'async function outer(): Promise<void> {',
  '  await inner()',
  '}',
  '',
  'async function viaAnonymous(): Promise<void> {',
  '  await (async () => {',
  '    await Promise.resolve()',
  "    throw new Error('anonymous')",
  '  })()',
  '}',
  '',
  'async function stackOf(run: () => Promise<void>): Promise<string> {',
  '  try {',
  '    await run()',
  '  } catch (error) {',
  "    return (error as Error).stack ?? ''",
  '  }',
  "  return ''",
  '}',
  '',
  'export const chain = (): Promise<string> => stackOf(outer)',
  'export const anonymous = (): Promise<string> => stackOf(viaAnonymous)',
  '',
  'export const anonymousAwaiter = (): Promise<string> =>',
  '  stackOf(async () => {',
  '    await inner()',
  '  })',
  '',
  'const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (',
  '  ...parameters: string[]',
  ') => (...args: unknown[]) => Promise<void>',
  "const made = new AsyncFunction('inner', 'await inner()')",
  'export const madeAwaiter = (): Promise<string> => stackOf(() => made(inner))',
  '',
]
const SOURCE = LINES.join('\n')
/** The line of the awaiting anonymous arrow's `await`. */
const ARROW_AWAIT = LINES.indexOf('    await inner()') + 1

type Entry = 'chain' | 'anonymous' | 'anonymousAwaiter' | 'madeAwaiter'

async function framesOf(frameNames: 'mapped-name' | 'engine', entry: Entry): Promise<string> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-loader-async-')))
  roots.push(root)
  const file = join(root, 'awaiting.ts')
  writeFileSync(file, SOURCE)
  const loader = await createProjectLoader(root, CONFIG, neutralPolicy.module)
  const uninstall = installSourceMappedStacks(loader, { frameNames })
  try {
    const exported = await loader
      .createFileRegistry(file, { tier: 'registry' })
      .import<Record<Entry, () => Promise<string>>>(file)
    const stack = await exported[entry]()
    return stack
      .split('\n')
      .filter((line) => line.includes(`${file}:`) || line.includes('eval at'))
      .map((line) => line.replaceAll(`${root}/`, ''))
      .join('\n')
  } finally {
    uninstall()
  }
}

test('engine keeps V8’s async prefix on an awaiting caller', async () => {
  expect(await framesOf('engine', 'chain')).toMatch(/^\s+at async outer \(awaiting\.ts:7:3\)$/m)
})

test('mapped-name writes an awaiting caller without the async prefix', async () => {
  const frames = await framesOf('mapped-name', 'chain')
  expect(frames).toMatch(/^\s+at outer \(awaiting\.ts:7:3\)$/m)
  expect(frames).not.toContain('async ')
})

test('mapped-name writes an anonymous function’s frame as a bare location', async () => {
  const frames = await framesOf('mapped-name', 'anonymous')
  expect(frames).toMatch(/^\s+at awaiting\.ts:13:11$/m)
  expect(frames).toMatch(/^\s+at viaAnonymous \(awaiting\.ts:11:3\)$/m)
  expect(frames).not.toContain('async ')
})

test('mapped-name writes an awaiting anonymous function as a bare location', async () => {
  const frames = await framesOf('mapped-name', 'anonymousAwaiter')
  expect(frames).toMatch(new RegExp(`^\\s+at awaiting\\.ts:${ARROW_AWAIT}:5$`, 'm'))
  expect(frames).not.toContain('async ')
})

test('engine keeps the async prefix on an awaiting frame of code made at run time', async () => {
  expect(await framesOf('engine', 'madeAwaiter')).toMatch(/^\s+at async .*eval at /m)
})

test('mapped-name writes an awaiting frame of code made at run time without async', async () => {
  const frames = await framesOf('mapped-name', 'madeAwaiter')
  expect(frames).toMatch(/eval at /)
  expect(frames).not.toContain('async ')
})
