import { mkdtempSync, readdirSync, rmSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'provino'
import { createHostedStore, type HostedEntry, hostedEntryKey } from './hosted-store.ts'
import { prepareCache, pruneCache } from './maintenance.ts'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'provino-hosted-'))
  dirs.push(dir)
  return dir
}

const entry: HostedEntry = {
  code: 'module.exports = "é"\n',
  map: { version: 3, sources: ['a.ts'], names: [], mappings: 'AAAA' },
  canInstrument: true,
  transformerCacheKey: 'key-1',
}
const parts = {
  fingerprint: 'f',
  filename: '/p/a.ts',
  transformerKey: 'k' as string | null,
  source: 'x',
  instrument: false,
  mode: 'sync' as const,
}

test('an entry round trips with its map, flags and key, and `has` reads its header alone', () => {
  const store = createHostedStore(tempDir())
  const key = hostedEntryKey(parts)
  expect(store.get(key)).toBeUndefined()
  expect(store.has(key)).toBe(false)
  store.set(key, entry)
  expect(store.get(key)).toEqual(entry)
  expect(store.has(key)).toBe(true)
  store.set(hostedEntryKey({ ...parts, filename: '/p/b.ts' }), { ...entry, map: null })
  expect(store.get(hostedEntryKey({ ...parts, filename: '/p/b.ts' }))?.map).toBeNull()
})

test('each part of the key moves it, and the content stands in for a missing transformer key', () => {
  const base = hostedEntryKey(parts)
  for (const changed of [
    { fingerprint: 'g' },
    { filename: '/p/c.ts' },
    { transformerKey: 'k2' },
    { instrument: true },
    { mode: 'async' as const },
  ]) {
    expect(hostedEntryKey({ ...parts, ...changed })).not.toBe(base)
  }
  const none = { ...parts, transformerKey: null }
  expect(hostedEntryKey(none)).not.toBe(hostedEntryKey({ ...none, source: 'y' }))
  // With a transformer key the source is not read: the key covers it.
  expect(hostedEntryKey({ ...parts, source: 'y' })).toBe(base)
})

test('a torn entry reads as a miss', () => {
  const dir = tempDir()
  const store = createHostedStore(dir)
  const key = hostedEntryKey(parts)
  store.set(key, entry)
  const shard = join(dir, 'h', key.slice(0, 2))
  const file = join(shard, key)
  truncateSync(file, 20)
  expect(store.get(key)).toBeUndefined()
  expect(store.has(key)).toBe(false)
})

test('pruneCache ages the hosted entries out with the rest, and a lockfile change wipes them', () => {
  const dir = tempDir()
  const store = createHostedStore(dir)
  const old = hostedEntryKey(parts)
  const fresh = hostedEntryKey({ ...parts, filename: '/p/z.ts' })
  store.set(old, entry)
  store.set(fresh, entry)
  const past = new Date(Date.now() - 60_000)
  utimesSync(join(dir, 'h', old.slice(0, 2), old), past, past)
  const result = pruneCache(dir, 1)
  expect(result.removed).toBe(2)
  expect(store.get(old)).toBeUndefined()

  store.set(fresh, entry)
  prepareCache(dir, 'one')
  store.set(fresh, entry)
  prepareCache(dir, 'two')
  expect(readdirSync(dir)).not.toContain('h')
})

test('a shard directory removed under the store is made again, and the write reports it', () => {
  const dir = tempDir()
  const store = createHostedStore(dir)
  const key = hostedEntryKey(parts)
  expect(store.set(key, entry)).toBe(true)
  rmSync(join(dir, 'h'), { recursive: true, force: true })
  expect(store.set(key, entry)).toBe(true)
  expect(store.get(key)).toEqual(entry)
})

test('a write that cannot be made says so', () => {
  const dir = tempDir()
  // A file where the shard root should be: no directory can be made under it.
  writeFileSync(join(dir, 'h'), '')
  const store = createHostedStore(dir)
  expect(store.set(hostedEntryKey(parts), entry)).toBe(false)
  expect(store.get(hostedEntryKey(parts))).toBeUndefined()
})
