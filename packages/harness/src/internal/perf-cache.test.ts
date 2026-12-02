import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'provino'
import { HarnessError } from '../errors.ts'
import { seedPerfCache } from './perf-cache.ts'

/** A work directory whose `.jest-cache` holds the perf caches `caches` gives (by the root). */
async function withCaches(
  caches: (root: string) => Record<string, unknown>,
  body: (dir: string, root: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'perf-cache-'))
  const dir = path.join(root, '.jest-cache')
  try {
    await mkdir(dir)
    for (const [name, cache] of Object.entries(caches(root))) {
      await writeFile(path.join(dir, name), JSON.stringify(cache))
    }
    await body(dir, root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  return error instanceof HarnessError ? error.code : String(error)
}

const twoFiles = (root: string): Record<string, unknown> => ({
  'perf-cache-abc': {
    [path.join(root, 'a.test.ts')]: [1, 31],
    [path.join(root, 'b.test.ts')]: [1, 7],
  },
})

test('each file the cache holds takes its time, and null removes its entry', async () => {
  await withCaches(twoFiles, async (dir, root) => {
    await seedPerfCache(dir, { 'a.test.ts': 300, 'b.test.ts': null }, [root], 'f')
    const written: unknown = JSON.parse(await readFile(path.join(dir, 'perf-cache-abc'), 'utf8'))
    expect(written).toEqual({ [path.join(root, 'a.test.ts')]: [1, 300] })
  })
})

test('a file with no time, or a time for no file, is a bad before entry', async () => {
  await withCaches(twoFiles, async (dir, root) => {
    expect(await codeOf(seedPerfCache(dir, { 'a.test.ts': 1 }, [root], 'f'))).toBe(
      'HARNESS_FIXTURE_BAD_BEFORE',
    )
    expect(
      await codeOf(
        seedPerfCache(dir, { 'a.test.ts': 1, 'b.test.ts': 2, 'z.test.ts': 3 }, [root], 'f'),
      ),
    ).toBe('HARNESS_FIXTURE_BAD_BEFORE')
  })
})

test('a cache directory without exactly one perf cache fails the recording', async () => {
  await withCaches(
    () => ({}),
    async (dir, root) => {
      expect(await codeOf(seedPerfCache(dir, { 'a.test.ts': 1 }, [root], 'f'))).toBe(
        'HARNESS_RUN_INCOMPLETE',
      )
    },
  )
  await withCaches(
    () => ({ 'perf-cache-1': {}, 'perf-cache-2': {} }),
    async (dir, root) => {
      expect(await codeOf(seedPerfCache(dir, { 'a.test.ts': 1 }, [root], 'f'))).toBe(
        'HARNESS_RUN_INCOMPLETE',
      )
    },
  )
})
