import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, onTestFinished, test } from 'provino'
import { createReporterBus } from '../bus.ts'
import { FIXTURE_FILES, FIXTURE_SNAPSHOTS, playRun } from '../internal/test-support.ts'
import { jsonReporter } from '../normalized-json/reporter.ts'
import type { TextSink } from '../sink.ts'
import { BlobError } from './format.ts'
import { mergeBlobs } from './merge.ts'
import { type LoadedBlob, readBlobDirectory } from './read.ts'
import { blobReporter } from './reporter.ts'

const OPTIONS = { snapshots: FIXTURE_SNAPSHOTS, durationMs: 1234 }
const CLOCK = (): number => 0

function collecting(): { sink: TextSink; text: () => string } {
  let text = ''
  return {
    sink: {
      write: (chunk) => {
        text += chunk
      },
    },
    text: () => text,
  }
}

function json(sink: TextSink): ReturnType<typeof jsonReporter> {
  return jsonReporter({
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
    const direct = collecting()
    await playRun(createReporterBus([json(direct.sink)]), FIXTURE_FILES, OPTIONS)

    const blob = blobReporter({ outputDir: dir, version: '9.9.9' })
    await playRun(createReporterBus([blob]), FIXTURE_FILES, OPTIONS)
    assert.deepEqual(await readdir(dir), ['blob.jsonl'])

    const merge = mergeBlobs(await readBlobDirectory(dir), '9.9.9')
    const merged = collecting()
    const bus = createReporterBus([json(merged.sink)])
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
  })
})
