// How a worker thread's end becomes a `WorkerExit` (T9.5): a heap OOM is `oom` with or without a
// limit the transport set.
import assert from 'node:assert/strict'
import { getHeapStatistics } from 'node:v8'
import { describe, expect, it } from 'provino'
import { ownFlagsDropped, refusedFlags, threadExit } from './threads.ts'

describe('threadExit', () => {
  it('is the exit code when the thread did not run out of memory', () => {
    assert.deepEqual(threadExit(0, false, undefined), { type: 'exit', code: 0 })
    assert.deepEqual(threadExit(3, false, 64), { type: 'exit', code: 3 })
  })

  it('is `oom` with the limit the thread ran under', () => {
    assert.deepEqual(threadExit(1, true, 64), { type: 'oom', limitMb: 64 })
  })

  it("is `oom` with V8's default limit when no limit is known, as a fork's is", () => {
    const fallback = Math.round(getHeapStatistics().heap_size_limit / (1024 * 1024))
    assert.deepEqual(threadExit(1, true, undefined), { type: 'oom', limitMb: fallback })
  })
})

describe('refusedFlags', () => {
  it("reads the flags Node's ERR_WORKER_INVALID_EXEC_ARGV names", () => {
    const error = Object.assign(
      new Error('Initiated Worker with invalid execArgv flags: --no-wasm-code-gc, --title=x'),
      { code: 'ERR_WORKER_INVALID_EXEC_ARGV' },
    )
    expect(refusedFlags(error)).toEqual(['--no-wasm-code-gc', '--title=x'])
  })

  it('is undefined for any other error', () => {
    expect(
      refusedFlags(new Error('Initiated Worker with invalid execArgv flags: --x')),
    ).toBeUndefined()
    expect(
      refusedFlags(Object.assign(new Error('nope'), { code: 'ERR_WORKER_INVALID_EXEC_ARGV' })),
    ).toBeUndefined()
    expect(refusedFlags('a string')).toBeUndefined()
  })
})

describe('ownFlagsDropped', () => {
  const own = ['--conditions=provino-source', '--no-wasm-code-gc']

  it('drops the refused flags when the coordinator runs with every one of them', () => {
    expect(ownFlagsDropped([...own, '--conditions=custom'], ['--no-wasm-code-gc'], own)).toEqual([
      '--conditions=provino-source',
      '--conditions=custom',
    ])
  })

  it('drops a refused flag’s value when it is the next token, by position', () => {
    expect(
      ownFlagsDropped(['--title', 'foo', '--conditions=x'], ['--title'], ['--title', 'foo']),
    ).toEqual(['--conditions=x'])
    expect(
      ownFlagsDropped(['--title=foo', 'foo', '--conditions=x'], ['--title=foo'], ['--title=foo']),
    ).toEqual(['foo', '--conditions=x'])
  })

  it("is undefined when a refused flag is not the coordinator's", () => {
    expect(
      ownFlagsDropped([...own, '--expose-gc'], ['--no-wasm-code-gc', '--expose-gc'], own),
    ).toBeUndefined()
    expect(ownFlagsDropped(own, [], own)).toBeUndefined()
  })
})
