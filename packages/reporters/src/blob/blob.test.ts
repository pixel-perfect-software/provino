import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FileInfo, Reporter, RunInfo } from '@provino/types'
import { describe, onTestFinished, test } from 'provino'
import { createReporterBus } from '../bus.ts'
import {
  FIXTURE_FILES,
  FIXTURE_SNAPSHOTS,
  fileInfo,
  output,
  playRun,
  taskId,
} from '../internal/test-support.ts'
import { normalizedJsonReporter } from '../normalized-json/reporter.ts'
import type { TextSink } from '../sink.ts'
import { BLOB_FORMAT, BlobError, type BlobErrorCode, type BlobHeader } from './format.ts'
import { mergeBlobs } from './merge.ts'
import { type LoadedBlob, readBlob, readBlobDirectory } from './read.ts'
import { blobReporter } from './reporter.ts'

const OPTIONS = { snapshots: FIXTURE_SNAPSHOTS, durationMs: 1234 }
const CLOCK = (): number => 0

function json(sink: TextSink): ReturnType<typeof normalizedJsonReporter> {
  return normalizedJsonReporter({
    stream: sink,
    suite: 's',
    runner: 'r',
    runnerVersion: '1',
    ci: false,
    now: CLOCK,
  })
}

async function directory(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'provino-blob-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

describe('the blob reporter and its merge', () => {
  test('a run written to a blob and merged tells the reporters what the run did', async () => {
    const dir = await directory()
    const direct = output()
    await playRun(createReporterBus([json(direct)]), FIXTURE_FILES, OPTIONS)

    const blob = blobReporter({ outputDir: dir, version: '9.9.9' })
    await playRun(createReporterBus([blob]), FIXTURE_FILES, OPTIONS)
    assert.deepEqual(await readdir(dir), ['blob.jsonl'])

    const merge = mergeBlobs(await readBlobDirectory(dir), '9.9.9')
    const merged = output()
    const bus = createReporterBus([json(merged)])
    await merge.play(bus)
    await bus.emit('run:end', merge.summary)
    assert.equal(merged.text(), direct.text())
  })

  test('a run that never ended leaves no blob', async () => {
    const dir = await directory()
    const blob = blobReporter({ outputDir: dir, version: '1' })
    const bus = createReporterBus([blob])
    await bus.emit('run:start', { root: '/p', projects: [''], startTime: 0, watch: false }, [])
    const names = await readdir(dir)
    assert.equal(names.length, 1)
    assert.match(names[0] ?? '', /^blob\.jsonl\..*\.tmp$/)
    await blob.abandon()
    assert.deepEqual(await readdir(dir), [])
    await writeFile(join(dir, 'blob.jsonl'), '["h",{"format":1')
    await assert.rejects(readBlobDirectory(dir), (error: unknown) => error instanceof BlobError)
  })

  describe('a set that is not the shards of one run', () => {
    async function shardBlobs(): Promise<readonly LoadedBlob[]> {
      const dir = await directory()
      await playRun(
        createReporterBus([blobReporter({ outputDir: dir, version: '1' })]),
        FIXTURE_FILES,
        OPTIONS,
      )
      return readBlobDirectory(dir)
    }

    function shard(
      blob: LoadedBlob,
      index: number,
      count: number,
      over: Partial<LoadedBlob['header']> = {},
    ): LoadedBlob {
      return {
        ...blob,
        header: { ...blob.header, ...over, info: { ...blob.header.info, shard: { index, count } } },
      }
    }

    test('is refused with the reason', async () => {
      const [one] = await shardBlobs()
      assert.ok(one)
      const refused = (blobs: readonly LoadedBlob[], pattern: RegExp, version = '1'): void =>
        assert.throws(
          () => mergeBlobs(blobs, version),
          (error: unknown) => error instanceof BlobError && pattern.test(error.message),
        )
      refused([shard(one, 1, 2)], /shard 2 of 2 is missing/)
      refused([shard(one, 1, 2), shard(one, 1, 2)], /two blobs are shard 1 of 2/)
      refused([shard(one, 1, 2), shard(one, 2, 3)], /is a shard of 3/)
      refused([one, one], /only the shards of one run/)
      refused([one], /written by Provino 1, and this is Provino 2/, '2')
      refused([shard(one, 1, 2), shard(one, 2, 2)], /is in shard 1\/2 .* and in shard 2\/2/)
      refused(
        [
          shard(one, 1, 2, { coverage: true }),
          shard({ ...one, header: { ...one.header, files: [] } }, 2, 2),
        ],
        /coverage was collected/,
      )
    })

    test('is refused when its shards are of different runs: commit, run id or file list', async () => {
      const [one] = await shardBlobs()
      assert.ok(one)
      const other = { ...one, header: { ...one.header, files: [] } }
      const at = (blob: LoadedBlob, index: number, run: BlobHeader['run'], listHash = 'L') => ({
        ...blob,
        header: {
          ...blob.header,
          run,
          info: { ...blob.header.info, shard: { index, count: 2, listHash } },
        },
      })
      const refused = (blobs: readonly LoadedBlob[], pattern: RegExp): void =>
        assert.throws(
          () => mergeBlobs(blobs, '1'),
          (error: unknown) =>
            error instanceof BlobError &&
            error.code === 'BLOB_SET' &&
            /is not of the same run/.test(error.message) &&
            pattern.test(error.message),
        )
      refused([at(one, 1, { commit: 'aaa' }), at(other, 2, { commit: 'bbb' })], /commit is bbb/)
      refused([at(one, 1, { commit: 'aaa' }), at(other, 2, {})], /commit is not recorded/)
      refused([at(one, 1, { id: '7' }), at(other, 2, { id: '8' })], /run id/)
      refused([at(one, 1, {}, 'L'), at(other, 2, {}, 'M')], /another list of test files/)
      // The same commit, id and list are one run.
      const same = { commit: 'aaa', id: '7' }
      assert.equal(
        mergeBlobs([at(one, 1, same), at(other, 2, same)], '1').files.length,
        one.header.files.length,
      )
    })
  })

  test('the reporter records the run it was given in the header', async () => {
    const dir = await directory()
    const blob = blobReporter({ outputDir: dir, version: '1', run: { commit: 'c0ffee', id: '42' } })
    await playRun(createReporterBus([blob]), FIXTURE_FILES, OPTIONS)
    const [read] = await readBlobDirectory(dir)
    assert.deepEqual(read?.header.run, { commit: 'c0ffee', id: '42' })
  })

  test('a merge gives each shard workers of its own, and puts every shard on one clock', async () => {
    const info = (startTime: number, index: number): RunInfo => ({
      root: '/p',
      projects: [''],
      startTime,
      watch: false,
      shard: { index, count: 2 },
    })
    const file = (path: string): FileInfo => fileInfo(path)
    // Two shards whose only worker was worker 1, on clocks 4 seconds apart.
    const blob = (index: number, startTime: number, path: string): LoadedBlob => ({
      file: `blob-${index}-of-2.jsonl`,
      header: {
        format: BLOB_FORMAT,
        provino: '1',
        coverage: true,
        run: {},
        info: info(startTime, index),
        files: [file(path)],
      },
      events: [
        ['file:start', [file(path), 1]],
        [
          'task:start',
          [{ id: taskId(path) }, { type: 'test-start', id: taskId(path), t: startTime + 10 }],
        ],
      ],
      takes: [
        { kind: 'istanbul', workerId: 1, data: {} } as unknown as LoadedBlob['takes'][number],
      ],
      summary: { reason: 'passed', files: [], unhandled: [], durationMs: 20 },
    })
    const merge = mergeBlobs([blob(1, 1000, 'a.test.ts'), blob(2, 5000, 'b.test.ts')], '1')
    const workers: number[] = []
    const times: number[] = []
    const listener: Reporter = {
      name: 'listener',
      'file:start': (_file, workerId) => void workers.push(workerId),
      'task:start': (_task, event) => void times.push(event.t),
    }
    await merge.play(createReporterBus([listener]))
    assert.equal(
      new Set(workers).size,
      2,
      `each shard's worker 1 is its own: ${workers.join(', ')}`,
    )
    assert.deepEqual(
      merge.takes.map((take) => take.workerId),
      workers,
      'a take carries the id its shard’s events were given',
    )
    // Each shard's time from its own start, on the merged run's clock: both 10 ms in.
    assert.deepEqual(times, [1010, 1010])
    assert.equal(merge.info.startTime, 1000)
  })

  describe('a file that is not a whole blob is refused with BLOB_UNREADABLE, never a TypeError', () => {
    const SUMMARY = '["x",{"reason":"passed","files":[],"unhandled":[],"durationMs":1}]'
    const HEADER = JSON.stringify([
      'h',
      {
        format: BLOB_FORMAT,
        provino: '1',
        coverage: false,
        run: {},
        info: { root: '/p', projects: [''], startTime: 0, watch: false },
        files: [],
      },
    ])
    const cases: readonly (readonly [string, string, BlobErrorCode])[] = [
      [
        'a header with no info or files',
        `["h",{"format":${BLOB_FORMAT}}]\n${SUMMARY}\n`,
        'BLOB_UNREADABLE',
      ],
      [
        'a header with no run',
        `${HEADER.replace(',"run":{}', '')}\n${SUMMARY}\n`,
        'BLOB_UNREADABLE',
      ],
      ['an event no blob keeps', `${HEADER}\n["e","run:end",[]]\n${SUMMARY}\n`, 'BLOB_UNREADABLE'],
      [
        'an event with no arguments',
        `${HEADER}\n["e","file:end"]\n${SUMMARY}\n`,
        'BLOB_UNREADABLE',
      ],
      ['a take of no kind', `${HEADER}\n["t",{"workerId":1}]\n${SUMMARY}\n`, 'BLOB_UNREADABLE'],
      ['a summary with no files', `${HEADER}\n["x",{"reason":"passed"}]\n`, 'BLOB_UNREADABLE'],
      ['a line of no kind', `${HEADER}\n["q",1]\n${SUMMARY}\n`, 'BLOB_UNREADABLE'],
      ['no last line', `${HEADER}\n`, 'BLOB_INCOMPLETE'],
    ]
    for (const [name, text, code] of cases) {
      test(name, async () => {
        const dir = await directory()
        const path = join(dir, 'blob.jsonl')
        await writeFile(path, text)
        await assert.rejects(readBlob(path), (error: unknown) => {
          assert.ok(error instanceof BlobError, String(error))
          assert.equal(error.code, code, error.message)
          return true
        })
      })
    }

    test('a whole one reads', async () => {
      const dir = await directory()
      const path = join(dir, 'blob.jsonl')
      await writeFile(path, `${HEADER}\n${SUMMARY}\n`)
      assert.equal((await readBlob(path)).summary.reason, 'passed')
    })
  })
})
