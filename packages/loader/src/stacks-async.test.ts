// D279: under `mapped-name` an awaiting caller's frame is laid out as source-map-support's
// `CallSiteToString` lays it out (no `async `); `engine` keeps V8's.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { neutralPolicy } from '@provino/policy'
import type { SerializedLoaderConfig } from '@provino/types'
import { afterAll, test } from 'provino'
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

const SOURCE = [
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
].join('\n')

async function framesOf(
  frameNames: 'mapped-name' | 'engine',
  entry: 'chain' | 'anonymous',
): Promise<string[]> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-loader-async-')))
  roots.push(root)
  mkdirSync(root, { recursive: true })
  const file = join(root, 'awaiting.ts')
  writeFileSync(file, SOURCE)
  const loader = await createProjectLoader(root, CONFIG, neutralPolicy.module)
  const uninstall = installSourceMappedStacks(loader, { frameNames })
  try {
    const exported = await loader
      .createFileRegistry(file, { tier: 'registry' })
      .import<Record<typeof entry, () => Promise<string>>>(file)
    const stack = await exported[entry]()
    return stack
      .split('\n')
      .filter((line) => line.includes(`${file}:`))
      .map((line) => line.replace(`${root}/`, ''))
  } finally {
    uninstall()
  }
}

test('engine keeps V8’s async prefix on an awaiting caller', async () => {
  const frames = await framesOf('engine', 'chain')
  assert.ok(
    frames.some((line) => /^\s+at async outer \(awaiting\.ts:7:3\)$/.test(line)),
    frames.join('\n'),
  )
})

test('mapped-name writes an awaiting caller without the async prefix', async () => {
  const frames = await framesOf('mapped-name', 'chain')
  assert.ok(
    frames.some((line) => /^\s+at outer \(awaiting\.ts:7:3\)$/.test(line)),
    frames.join('\n'),
  )
  assert.ok(!frames.some((line) => line.includes('async ')), frames.join('\n'))
})

test('mapped-name writes an anonymous function’s frame as a bare location', async () => {
  const frames = await framesOf('mapped-name', 'anonymous')
  assert.ok(
    frames.some((line) => /^\s+at awaiting\.ts:13:11$/.test(line)),
    frames.join('\n'),
  )
  assert.ok(
    frames.some((line) => /^\s+at viaAnonymous \(awaiting\.ts:11:3\)$/.test(line)),
    frames.join('\n'),
  )
  assert.ok(!frames.some((line) => line.includes('async ')), frames.join('\n'))
})
