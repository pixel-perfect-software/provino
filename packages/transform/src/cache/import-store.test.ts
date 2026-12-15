import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'provino'
import { createImportStore } from './import-store.ts'
import { createTransformCache } from './store.ts'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'provino-imports-'))
  dirs.push(dir)
  return dir
}

const HASH = 'ab'.repeat(32)

function entryPath(dir: string): string {
  const shard = join(dir, HASH.slice(0, 2))
  const name = readdirSync(shard).find((entry) => entry.endsWith('.imports'))
  return join(shard, name ?? 'missing')
}

test('round trips a list of specifiers', () => {
  const store = createImportStore(tempDir(), 'scan-1')
  expect(store.get(HASH)).toBeNull()
  store.set(HASH, ['./a', 'b'])
  expect(store.get(HASH)).toEqual(['./a', 'b'])
})

test('a torn entry, a bad value and another version are misses', () => {
  const dir = tempDir()
  const store = createImportStore(dir, 'scan-1')
  store.set(HASH, ['./a', './b', './c'])
  const path = entryPath(dir)
  const whole = readFileSync(path)
  truncateSync(path, whole.length - 3)
  expect(store.get(HASH)).toBeNull()
  writeFileSync(path, 'not json')
  expect(store.get(HASH)).toBeNull()
  writeFileSync(path, JSON.stringify({ v: 1, scanner: 'scan-1', imports: [] }))
  expect(store.get(HASH)).toBeNull()
  writeFileSync(path, JSON.stringify({ v: 2, scanner: 'scan-1', imports: [1] }))
  expect(store.get(HASH)).toBeNull()
})

test("an entry another scanner's version wrote is a miss", () => {
  const dir = tempDir()
  createImportStore(dir, 'scan-1').set(HASH, ['./a'])
  expect(createImportStore(dir, 'scan-2').get(HASH)).toBeNull()
  expect(createImportStore(dir, 'scan-1').get(HASH)).toEqual(['./a'])
})

test('the transform cache never reads an import entry as a record', () => {
  const dir = tempDir()
  createImportStore(dir, 'scan-1').set(HASH, ['./a'])
  expect(createTransformCache(dir).get(HASH)).toBeUndefined()
})
