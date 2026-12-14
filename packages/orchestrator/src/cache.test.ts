// The results cache: a round trip, versioning, and every way the file can be missing or wrong.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FileHistory } from '@provino/types'
import { afterAll, describe, expect, it } from 'provino'
import {
  createResultsCache,
  defaultCacheDir,
  isProvinoCacheDir,
  transformCacheDir,
} from './cache.ts'

const made: string[] = []
afterAll(async () => {
  await Promise.all(made.map((dir) => rm(dir, { recursive: true, force: true })))
})

async function scratch(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'provino-cache-')))
  made.push(dir)
  return dir
}

const history = (durationMs: number, failed = false): FileHistory => ({
  durationMs,
  failed,
  tests: 3,
  at: 1_700_000_000_000,
})

describe('createResultsCache', () => {
  it('has the default directory under node_modules/.cache/provino', () => {
    assert.equal(
      defaultCacheDir(join('root', 'app')),
      join('root', 'app', 'node_modules', '.cache', 'provino'),
    )
  })

  it('round-trips what was recorded through results.json', async () => {
    const dir = await scratch()
    const cache = createResultsCache(dir)
    cache.record('web', 'a.test.ts', history(12.5, true))
    cache.record('web', 'sub/b.test.ts', history(3))
    cache.record('api', 'a.test.ts', history(99))
    await cache.write()

    const next = createResultsCache(dir)
    assert.deepEqual(next.get('web', 'a.test.ts'), history(12.5, true))
    assert.deepEqual(next.get('web', 'sub/b.test.ts'), history(3))
    assert.deepEqual(next.get('api', 'a.test.ts'), history(99))
    assert.equal(next.get('api', 'b.test.ts'), undefined)
    assert.equal(next.get('other', 'a.test.ts'), undefined)
  })

  it('writes version 3 with the projects keyed by name and path', async () => {
    const dir = await scratch()
    const cache = createResultsCache(dir)
    cache.record('', 'a.test.ts', history(1))
    await cache.write()
    const written: unknown = JSON.parse(await readFile(join(dir, 'results.json'), 'utf8'))
    assert.deepEqual(written, { version: 3, projects: { '': { 'a.test.ts': history(1) } } })
  })

  it('creates the directory, and leaves no temporary file behind', async () => {
    const dir = join(await scratch(), 'node_modules', '.cache', 'provino')
    const cache = createResultsCache(dir)
    cache.record('p', 'a.test.ts', history(1))
    await cache.write()
    assert.deepEqual(await readdir(dir), ['results.json'])
  })

  it('keeps the history of files a run did not touch when it writes', async () => {
    const dir = await scratch()
    const first = createResultsCache(dir)
    first.record('p', 'old.test.ts', history(5))
    await first.write()
    const second = createResultsCache(dir)
    second.record('p', 'new.test.ts', history(7))
    await second.write()
    const third = createResultsCache(dir)
    assert.deepEqual(third.get('p', 'old.test.ts'), history(5))
    assert.deepEqual(third.get('p', 'new.test.ts'), history(7))
  })

  it('keeps the externals each project learned (D127), merged with what another run wrote', async () => {
    const dir = await scratch()
    const first = createResultsCache(dir)
    const second = createResultsCache(dir)
    first.learnExternals('p', [['node_modules/a/index.js', '1.0.0']])
    first.learnExternals('p', [
      ['node_modules/a/index.js', '1.0.0'],
      ['node_modules/a/dep.js', '1.0.0'],
    ])
    second.learnExternals('p', [['node_modules/b/index.js', '']])
    second.learnExternals('q', [['node_modules/c/index.js', '2.0.0']])
    assert.deepEqual(
      [...first.externals('p').keys()],
      ['node_modules/a/index.js', 'node_modules/a/dep.js'],
    )
    await first.write()
    await second.write()
    const merged = createResultsCache(dir)
    assert.deepEqual(
      [...merged.externals('p')],
      [
        ['node_modules/a/index.js', '1.0.0'],
        ['node_modules/a/dep.js', '1.0.0'],
        ['node_modules/b/index.js', ''],
      ],
    )
    assert.deepEqual([...merged.externals('q')], [['node_modules/c/index.js', '2.0.0']])
    assert.equal(merged.externals('none').size, 0)
  })

  it('forgets an external here and in the disk’s copy at write, and learning it again keeps it', async () => {
    const dir = await scratch()
    const writer = createResultsCache(dir)
    writer.learnExternals('p', [
      ['node_modules/a/index.js', '1.0.0'],
      ['node_modules/b/index.js', '1.0.0'],
    ])
    await writer.write()
    const reader = createResultsCache(dir)
    reader.forgetExternals('p', ['node_modules/a/index.js', 'node_modules/b/index.js'])
    reader.learnExternals('p', [['node_modules/b/index.js', '2.0.0']])
    assert.deepEqual([...reader.externals('p')], [['node_modules/b/index.js', '2.0.0']])
    await reader.write()
    assert.deepEqual(
      [...createResultsCache(dir).externals('p')],
      [['node_modules/b/index.js', '2.0.0']],
    )
  })

  it('drops the externals of a project key with no history when it writes (a project removed, or its globs changed)', async () => {
    const dir = await scratch()
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, 'results.json'),
      JSON.stringify({
        version: 3,
        projects: { p: { 'a.test.js': history(5) }, emptied: { 'b.test.js': history(5) } },
        externals: {
          p: { 'node_modules/a/index.js': '1.0.0' },
          gone: { 'node_modules/b/index.js': '1.0.0' },
          emptied: { 'node_modules/c/index.js': '1.0.0' },
        },
      }),
    )
    const cache = createResultsCache(dir)
    cache.prune('emptied', new Set())
    cache.learnExternals('fresh', [['node_modules/d/index.js', '1.0.0']])
    await cache.write()
    const reread = createResultsCache(dir)
    assert.deepEqual(
      ['p', 'gone', 'emptied', 'fresh'].map((project) => [...reread.externals(project).keys()]),
      [['node_modules/a/index.js'], [], [], ['node_modules/d/index.js']],
      'kept for a project with history or one this run learned for, dropped for the others',
    )
  })

  it('reads no externals from an entry that is not a record of versions', async () => {
    const dir = await scratch()
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, 'results.json'),
      JSON.stringify({
        version: 3,
        projects: {},
        externals: { p: 'x', q: ['old.js'], r: { 'ok.js': '1.0.0' }, s: { 'bad.js': 1 } },
      }),
    )
    const cache = createResultsCache(dir)
    assert.deepEqual(
      ['p', 'q', 'r', 's'].map((project) => [...cache.externals(project)]),
      [[], [], [['ok.js', '1.0.0']], []],
    )
  })

  it('keeps what a run that overlapped wrote: two caches opened from one file, each with its own entry', async () => {
    const dir = await scratch()
    const seed = createResultsCache(dir)
    seed.record('p', 'seed.test.ts', history(9))
    await seed.write()

    // Both runs read `results.json` before either one writes.
    const first = createResultsCache(dir)
    const second = createResultsCache(dir)
    first.record('p', 'a.test.ts', history(1))
    second.record('p', 'b.test.ts', history(2))
    await first.write()
    await second.write()

    const merged = createResultsCache(dir)
    assert.deepEqual(merged.get('p', 'a.test.ts'), history(1), 'the first run’s entry survives')
    assert.deepEqual(merged.get('p', 'b.test.ts'), history(2))
    assert.deepEqual(merged.get('p', 'seed.test.ts'), history(9))
  })

  it('lets its own entry win over the disk’s for the same file', async () => {
    const dir = await scratch()
    const first = createResultsCache(dir)
    const second = createResultsCache(dir)
    first.record('p', 'a.test.ts', history(1))
    second.record('p', 'a.test.ts', history(2))
    await first.write()
    await second.write()
    assert.deepEqual(createResultsCache(dir).get('p', 'a.test.ts'), history(2))
  })

  it('reads the file again when it writes: a file that went bad since is empty, not an error', async () => {
    const dir = await scratch()
    const seed = createResultsCache(dir)
    seed.record('p', 'seed.test.ts', history(9))
    await seed.write()
    const cache = createResultsCache(dir)
    cache.record('p', 'a.test.ts', history(1))
    await writeFile(join(dir, 'results.json'), '{"version":2,"projects":')
    await cache.write()
    const next = createResultsCache(dir)
    assert.deepEqual(next.get('p', 'a.test.ts'), history(1))
    assert.equal(next.get('p', 'seed.test.ts'), undefined, 'unreadable history is no history')
  })

  it('writes the same file again without duplicating or losing anything', async () => {
    const dir = await scratch()
    const cache = createResultsCache(dir)
    cache.record('p', 'a.test.ts', history(1))
    await cache.write()
    await cache.write()
    assert.deepEqual(createResultsCache(dir).get('p', 'a.test.ts'), history(1))
  })

  it('prune drops the project’s entries for files that are not kept, from memory and from the disk', async () => {
    const dir = await scratch()
    const seed = createResultsCache(dir)
    seed.record('p', 'kept.test.ts', history(1))
    seed.record('p', 'gone.test.ts', history(2))
    seed.record('q', 'gone.test.ts', history(3))
    await seed.write()

    const cache = createResultsCache(dir)
    cache.prune('p', new Set(['kept.test.ts', 'new.test.ts']))
    assert.equal(cache.get('p', 'gone.test.ts'), undefined)
    assert.deepEqual(cache.get('p', 'kept.test.ts'), history(1))
    cache.record('p', 'new.test.ts', history(4))
    await cache.write()

    const next = createResultsCache(dir)
    assert.equal(next.get('p', 'gone.test.ts'), undefined, 'a file that is gone has no history')
    assert.deepEqual(next.get('p', 'kept.test.ts'), history(1))
    assert.deepEqual(next.get('p', 'new.test.ts'), history(4))
    assert.deepEqual(next.get('q', 'gone.test.ts'), history(3), 'another project is untouched')
  })

  it('prune also drops what another run wrote to the disk for a file that is not kept', async () => {
    const dir = await scratch()
    const cache = createResultsCache(dir)
    cache.prune('p', new Set(['kept.test.ts']))
    const other = createResultsCache(dir)
    other.record('p', 'stale.test.ts', history(5))
    other.record('p', 'kept.test.ts', history(6))
    await other.write()
    await cache.write()
    const next = createResultsCache(dir)
    assert.equal(next.get('p', 'stale.test.ts'), undefined)
    assert.deepEqual(next.get('p', 'kept.test.ts'), history(6))
  })

  it('prune with no files kept empties the project, and leaves no empty project behind', async () => {
    const dir = await scratch()
    const seed = createResultsCache(dir)
    seed.record('p', 'a.test.ts', history(1))
    seed.record('q', 'b.test.ts', history(2))
    await seed.write()
    const cache = createResultsCache(dir)
    cache.prune('p', new Set())
    await cache.write()
    const written: unknown = JSON.parse(await readFile(join(dir, 'results.json'), 'utf8'))
    assert.deepEqual(written, { version: 3, projects: { q: { 'b.test.ts': history(2) } } })
  })

  it('reads the file once: a later change on disk is not seen', async () => {
    const dir = await scratch()
    const first = createResultsCache(dir)
    first.record('p', 'a.test.ts', history(1))
    await first.write()
    const reader = createResultsCache(dir)
    const other = createResultsCache(dir)
    other.record('p', 'a.test.ts', history(2))
    await other.write()
    assert.deepEqual(reader.get('p', 'a.test.ts'), history(1))
  })

  it('is empty when there is no directory or no file', async () => {
    const dir = await scratch()
    assert.equal(createResultsCache(join(dir, 'missing')).get('p', 'a.test.ts'), undefined)
    await mkdir(join(dir, 'empty'))
    assert.equal(createResultsCache(join(dir, 'empty')).get('p', 'a.test.ts'), undefined)
  })

  it('is empty, not an error, when the file is corrupt or of another version', async () => {
    const dir = await scratch()
    const entry = { 'a.test.ts': history(1) }
    for (const text of [
      '{"version":3,"projects":{"p":',
      '',
      'null',
      '[]',
      JSON.stringify({ version: 1, projects: { p: entry } }),
      // 2 is the version before a record could hold an inputs hash, a tier and a coverage map.
      JSON.stringify({ version: 2, projects: { p: entry } }),
      JSON.stringify({ projects: { p: entry } }),
      JSON.stringify({ version: 3 }),
      JSON.stringify({ version: 3, projects: [] }),
    ]) {
      await writeFile(join(dir, 'results.json'), text)
      assert.equal(createResultsCache(dir).get('p', 'a.test.ts'), undefined, text)
    }
  })

  it('drops a bad entry and keeps the good ones', async () => {
    const dir = await scratch()
    await writeFile(
      join(dir, 'results.json'),
      JSON.stringify({
        version: 3,
        projects: {
          p: {
            'good.test.ts': history(4),
            'no-duration.test.ts': { failed: false, tests: 1, at: 0 },
            'text.test.ts': 'slow',
          },
          q: 'not files',
        },
      }),
    )
    const cache = createResultsCache(dir)
    assert.deepEqual(cache.get('p', 'good.test.ts'), history(4))
    assert.equal(cache.get('p', 'no-duration.test.ts'), undefined)
    assert.equal(cache.get('p', 'text.test.ts'), undefined)
    assert.equal(cache.get('q', 'x'), undefined)
  })

  it('keeps a record’s inputs hash, learned tier and coverage map through a round trip', async () => {
    const dir = await scratch()
    const full: FileHistory = {
      ...history(7),
      inputsHash: 'f'.repeat(40),
      tier: 'realm',
      coverage: { 'suite > test': ['fn#1', 'fn#2'] },
    }
    const cache = createResultsCache(dir)
    cache.record('p', 'a.test.ts', full)
    await cache.write()
    assert.deepEqual(createResultsCache(dir).get('p', 'a.test.ts'), full)
  })

  it('drops a record whose optional fields are the wrong type, and keeps its neighbours', async () => {
    const dir = await scratch()
    await writeFile(
      join(dir, 'results.json'),
      JSON.stringify({
        version: 3,
        projects: {
          p: {
            'ok.test.ts': history(1),
            'tier.test.ts': { ...history(2), tier: 'jail' },
            'hash.test.ts': { ...history(3), inputsHash: 7 },
            'coverage.test.ts': { ...history(4), coverage: { t: [1] } },
            'coverage-shape.test.ts': { ...history(5), coverage: ['t'] },
          },
        },
      }),
    )
    const cache = createResultsCache(dir)
    assert.deepEqual(cache.get('p', 'ok.test.ts'), history(1))
    for (const name of ['tier', 'hash', 'coverage', 'coverage-shape']) {
      assert.equal(cache.get('p', `${name}.test.ts`), undefined, name)
    }
  })

  it('replaces a corrupt file when it writes', async () => {
    const dir = await scratch()
    await writeFile(join(dir, 'results.json'), 'not json')
    const cache = createResultsCache(dir)
    cache.record('p', 'a.test.ts', history(1))
    await cache.write()
    assert.deepEqual(createResultsCache(dir).get('p', 'a.test.ts'), history(1))
  })

  it('rejects from write when the directory cannot be created, and leaves nothing behind', async () => {
    const dir = await scratch()
    await writeFile(join(dir, 'file'), '')
    const cache = createResultsCache(join(dir, 'file', 'inside'))
    cache.record('p', 'a.test.ts', history(1))
    await assert.rejects(cache.write())
    assert.deepEqual(await readdir(dir), ['file'])
  })
})

it('an explicit cacheDirectory moves both caches to <cacheDirectory>/provino (D70)', () => {
  assert.equal(
    defaultCacheDir(join('root', 'app'), join('ci', 'cache')),
    join('ci', 'cache', 'provino'),
  )
  assert.equal(
    transformCacheDir(join('root', 'app'), join('ci', 'cache')),
    join('ci', 'cache', 'provino', 't'),
  )
  assert.equal(
    transformCacheDir(join('root', 'app')),
    join('root', 'app', 'node_modules', '.cache', 'provino', 't'),
  )
})

describe('isProvinoCacheDir', () => {
  const TAG =
    'Signature: 8a477f597d28d172789f06886806bc55\n# This file is a cache directory tag created by Provino.\n'

  it('knows the directory by its results file or by the tag of what it holds: itself, the transform cache or the compile cache', async () => {
    for (const where of ['', 't', 'compile']) {
      const dir = await scratch()
      assert.equal(isProvinoCacheDir(dir), false, 'an empty directory is nobody’s')
      await mkdir(join(dir, where), { recursive: true })
      await writeFile(join(dir, where, 'CACHEDIR.TAG'), TAG)
      assert.equal(isProvinoCacheDir(dir), true, `a tag in ${where || 'the directory'}`)
    }
    const withResults = await scratch()
    await writeFile(join(withResults, 'results.json'), '{}')
    assert.equal(isProvinoCacheDir(withResults), true)
  })

  it('does not take another tool’s tag, in any of the three places', async () => {
    const dir = await scratch()
    await mkdir(join(dir, 'compile'))
    await writeFile(
      join(dir, 'compile', 'CACHEDIR.TAG'),
      'Signature: 8a477f597d28d172789f06886806bc55\n# by someone else\n',
    )
    assert.equal(isProvinoCacheDir(dir), false)
  })
})

describe('start cost', () => {
  const key = 'a1b2c3'
  /** The `startCosts` block of `results.json` in `dir`. */
  async function blockIn(
    dir: string,
  ): Promise<{ stamp: Record<string, unknown>; keys: Record<string, unknown> } | undefined> {
    const written = JSON.parse(await readFile(join(dir, 'results.json'), 'utf8')) as {
      startCosts?: { stamp: Record<string, unknown>; keys: Record<string, unknown> }
    }
    return written.startCosts
  }

  it('round-trips a start cost per worker key id through results.json, stamped with this machine and build', async () => {
    const dir = await scratch()
    const cache = createResultsCache(dir)
    expect(cache.startCost(key)).toBeUndefined()
    cache.recordStartCost(key, { readyMs: 480 })
    expect(cache.startCost(key)).toEqual({ readyMs: 480 })
    await cache.write()
    const next = createResultsCache(dir)
    expect(next.startCost(key)).toEqual({ readyMs: 480 })
    expect(next.startCost('other')).toBeUndefined()
    const block = await blockIn(dir)
    expect(block?.keys).toEqual({ [key]: { ready: [480], cold: [] } })
    const stamp = block?.stamp ?? {}
    expect(Object.keys(stamp).sort()).toEqual(['cpu', 'memory', 'node', 'parallelism', 'provino'])
    expect(stamp.node).toBe(process.version)
    expect(typeof stamp.parallelism).toBe('number')
    expect(typeof stamp.memory).toBe('number')
    expect(typeof stamp.provino).toBe('string')
  })

  it("keeps a key's ready and cold samples apart and reads its start cost as their medians", async () => {
    const dir = await scratch()
    const cache = createResultsCache(dir)
    cache.recordStartCost(key, { readyMs: 150, coldMs: 700 })
    cache.recordStartCost(key, { readyMs: 160 })
    cache.recordStartCost(key, { readyMs: 140, coldMs: 720 })
    expect(cache.startCost(key)).toEqual({ readyMs: 150, coldMs: 710 })
    await cache.write()
    expect(createResultsCache(dir).startCost(key)).toEqual({ readyMs: 150, coldMs: 710 })
    expect((await blockIn(dir))?.keys).toEqual({
      [key]: { ready: [150, 160, 140], cold: [700, 720] },
    })
  })

  it('ignores a block stamped by another machine or build, and replaces it at the next write', async () => {
    const dir = await scratch()
    const first = createResultsCache(dir)
    first.recordStartCost(key, { readyMs: 480 })
    await first.write()
    const path = join(dir, 'results.json')
    for (const field of ['node', 'cpu', 'parallelism', 'memory', 'provino']) {
      const data = JSON.parse(await readFile(path, 'utf8')) as {
        startCosts: { stamp: Record<string, unknown>; keys: Record<string, unknown> }
      }
      const stamp = { ...data.startCosts.stamp, [field]: `another ${field}` }
      await writeFile(path, JSON.stringify({ ...data, startCosts: { ...data.startCosts, stamp } }))
      expect(createResultsCache(dir).startCost(key)).toBeUndefined()
    }
    const next = createResultsCache(dir)
    next.recordStartCost(key, { readyMs: 90 })
    await next.write()
    expect(createResultsCache(dir).startCost(key)).toEqual({ readyMs: 90 })
    expect((await blockIn(dir))?.keys).toEqual({ [key]: { ready: [90], cold: [] } })
  })

  it('keeps the median of the last five of each kind, so one outlier does not dominate', async () => {
    const dir = await scratch()
    const cache = createResultsCache(dir)
    for (const ms of [500, 520, 9000, 480, 510, 505]) {
      cache.recordStartCost(key, { readyMs: ms, coldMs: ms })
    }
    // The first 500 fell out of the window: 520, 9000, 480, 510, 505.
    expect(cache.startCost(key)).toEqual({ readyMs: 510, coldMs: 510 })
    await cache.write()
    expect(createResultsCache(dir).startCost(key)).toEqual({ readyMs: 510, coldMs: 510 })
  })

  it('merges the samples two writers recorded since they opened', async () => {
    const dir = await scratch()
    const first = createResultsCache(dir)
    const second = createResultsCache(dir)
    first.recordStartCost(key, { readyMs: 400, coldMs: 100 })
    second.recordStartCost(key, { readyMs: 600 })
    second.recordStartCost('other', { readyMs: 50 })
    await first.write()
    await second.write()
    const merged = createResultsCache(dir)
    expect(merged.startCost(key)).toEqual({ readyMs: 500, coldMs: 100 })
    expect(merged.startCost('other')).toEqual({ readyMs: 50 })
  })

  it('ignores a time that is not a finite number of at least zero', async () => {
    const dir = await scratch()
    const cache = createResultsCache(dir)
    cache.recordStartCost(key, { readyMs: Number.NaN, coldMs: 5 })
    cache.recordStartCost(key, { readyMs: -3 })
    cache.recordStartCost(key, { readyMs: Number.POSITIVE_INFINITY })
    expect(cache.startCost(key)).toBeUndefined()
    cache.recordStartCost(key, { readyMs: 100, coldMs: -1 })
    expect(cache.startCost(key)).toEqual({ readyMs: 100 })
    await cache.write()
    expect(createResultsCache(dir).startCost(key)).toEqual({ readyMs: 100 })
  })

  it('reads start costs in the old array shape as none', async () => {
    const dir = await scratch()
    const stamped = createResultsCache(dir)
    stamped.recordStartCost('seed', { readyMs: 1 })
    await stamped.write()
    const stamp = (await blockIn(dir))?.stamp
    await writeFile(
      join(dir, 'results.json'),
      JSON.stringify({ version: 3, projects: {}, startCosts: { stamp, keys: { [key]: [480] } } }),
    )
    expect(createResultsCache(dir).startCost(key)).toBeUndefined()
  })

  it('reads a bad start cost entry as none, and keeps the file history', async () => {
    const dir = await scratch()
    const stamped = createResultsCache(dir)
    stamped.recordStartCost('seed', { readyMs: 1 })
    await stamped.write()
    const stamp = (await blockIn(dir))?.stamp
    await writeFile(
      join(dir, 'results.json'),
      JSON.stringify({
        version: 3,
        projects: { p: { 'a.test.ts': history(4) } },
        startCosts: {
          stamp,
          keys: {
            good: { ready: [300], cold: [] },
            text: { ready: ['x'], cold: [] },
            empty: { ready: [], cold: [700] },
            negative: { ready: [100], cold: [-1] },
            noCold: { ready: [100] },
            shape: 7,
          },
        },
      }),
    )
    const cache = createResultsCache(dir)
    expect(cache.startCost('good')).toEqual({ readyMs: 300 })
    for (const bad of ['text', 'empty', 'negative', 'noCold', 'shape']) {
      expect(cache.startCost(bad)).toBeUndefined()
    }
    expect(cache.get('p', 'a.test.ts')).toEqual(history(4))
  })

  it('is empty, never an error, from a file of another version, an unstamped block, or unparsable', async () => {
    const dir = await scratch()
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, 'results.json'),
      JSON.stringify({ version: 2, startCosts: { keys: { [key]: { ready: [1], cold: [] } } } }),
    )
    expect(createResultsCache(dir).startCost(key)).toBeUndefined()
    await writeFile(
      join(dir, 'results.json'),
      JSON.stringify({ version: 3, projects: {}, startCosts: { [key]: { recent: [1], at: 1 } } }),
    )
    expect(createResultsCache(dir).startCost(key)).toBeUndefined()
    await writeFile(join(dir, 'results.json'), '{ not json')
    expect(createResultsCache(dir).startCost(key)).toBeUndefined()
  })
})

describe('a file history with a warm time', () => {
  it("keeps a file's warm time, and drops only the history whose warm time is not a time", async () => {
    const dir = await scratch()
    const cache = createResultsCache(dir)
    cache.record('p', 'a.test.ts', { ...history(740), warmMs: 40 })
    cache.record('p', 'b.test.ts', history(5))
    await cache.write()
    const next = createResultsCache(dir)
    expect(next.get('p', 'a.test.ts')).toEqual({ ...history(740), warmMs: 40 })
    expect(next.get('p', 'b.test.ts')).toEqual(history(5))
    await writeFile(
      join(dir, 'results.json'),
      JSON.stringify({
        version: 3,
        projects: {
          p: {
            'a.test.ts': { ...history(4), warmMs: -1 },
            'b.test.ts': { ...history(4), warmMs: 'x' },
            'c.test.ts': { ...history(4), warmMs: 3 },
          },
        },
      }),
    )
    const read = createResultsCache(dir)
    expect(read.get('p', 'a.test.ts')).toBeUndefined()
    expect(read.get('p', 'b.test.ts')).toBeUndefined()
    expect(read.get('p', 'c.test.ts')).toEqual({ ...history(4), warmMs: 3 })
  })
})

describe('a file history from a partial run', () => {
  it('round-trips the partial mark, and an entry with a mark that is not a boolean is dropped', async () => {
    const dir = await scratch()
    const cache = createResultsCache(dir)
    cache.record('p', 'a.test.ts', { ...history(4), partial: true })
    cache.record('p', 'b.test.ts', history(5))
    await cache.write()
    const next = createResultsCache(dir)
    expect(next.get('p', 'a.test.ts')).toEqual({ ...history(4), partial: true })
    expect(next.get('p', 'b.test.ts')).toEqual(history(5))
    await writeFile(
      join(dir, 'results.json'),
      JSON.stringify({
        version: 3,
        projects: { p: { 'a.test.ts': { ...history(4), partial: 1 } } },
      }),
    )
    expect(createResultsCache(dir).get('p', 'a.test.ts')).toBeUndefined()
  })
})
