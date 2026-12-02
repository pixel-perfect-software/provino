// T5.12: `Runtime.cancel(reason)`. The running test's signal is aborted and its pending body given
// up, and every test that has not started is skipped as `cancelled` (a test-level `bail`). This is
// Provino's own behaviour, so it has tests, not recordings.
import type { TestContext } from '@provino/types'
import { describe, expect, test } from 'provino'
import { eventsOf, runScript } from '../internal/test-support.ts'

const withContext = { firstArg: 'context' } as const
const ctxFn = (fn: (ctx: TestContext) => unknown): never => fn as never
/** A body that never ends on its own. */
const forever = (): Promise<never> => new Promise<never>(() => {})

describe('Runtime.cancel', () => {
  test('gives up the running body, aborts its signal and skips what has not started', async () => {
    let aborted: unknown
    const run = await runScript(
      ({ test, describe, beforeAll, afterAll, afterEach }, step, runtime) => {
        afterEach(() => step('afterEach'))
        afterAll(() => step('afterAll'))
        test('a', () => step('a'))
        test(
          'b',
          ctxFn(async (ctx) => {
            ctx.signal.addEventListener('abort', () => {
              aborted = ctx.signal.reason
            })
            runtime.cancel('bail')
            await forever()
          }),
        )
        test('c', () => step('c'))
        test.todo('d')
        describe('inner', () => {
          beforeAll(() => step('inner beforeAll'))
          test('e', () => step('e'))
        })
      },
      withContext,
    )
    expect(run.trace).toEqual(['a', 'afterEach', 'afterEach', 'afterAll'])
    expect(run.states.b).toBe('skip')
    expect(run.results.b?.skipReason).toBe('cancelled')
    expect(run.errors.b).toEqual([])
    expect((aborted as { code?: unknown } | undefined)?.code).toBe('CORE_CANCELLED')
    expect(run.results.c?.skipReason).toBe('cancelled')
    expect(run.states.d, 'a todo stays a todo').toBe('todo')
    expect(run.states['inner > e']).toBe('skip')
    expect(run.results['inner > e']?.skipReason).toBe('cancelled')
    expect(run.suites.inner?.state).toBe('skip')
    expect(run.states.a).toBe('pass')
    expect(run.file.state, 'nothing failed: the file passes with its skipped tests').toBe('pass')
  })

  test('a test that failed keeps its failure, and is not retried', async () => {
    const run = await runScript(({ test }, step, runtime) => {
      test('fails', { retry: 2 }, () => {
        step('attempt')
        runtime.cancel('bail')
        throw new Error('boom')
      })
      test('later', () => step('later'))
    })
    expect(run.trace).toEqual(['attempt'])
    expect(run.states.fails).toBe('fail')
    expect(run.errors.fails).toEqual(['boom'])
    expect(run.results.later?.skipReason).toBe('cancelled')
    expect(run.file.state).toBe('fail')
  })

  test('a deferred retry is not run after a cancel: the first failure stands', async () => {
    const run = await runScript(
      ({ test }, step, runtime) => {
        test('fails', { retry: 2 }, () => {
          step('attempt')
          throw new Error('boom')
        })
        test('cancels', () => {
          step('cancels')
          runtime.cancel('bail')
        })
      },
      { retry: { timing: 'deferred' } },
    )
    expect(run.trace).toEqual(['attempt', 'cancels'])
    expect(run.states.fails).toBe('fail')
    expect(run.errors.fails).toEqual(['boom'])
    expect(run.states.cancels, 'a body that returned before the cancel took effect passed').toBe(
      'pass',
    )
  })

  test('the tests of a concurrent group still pending are given up too', async () => {
    const run = await runScript(({ test }, _step, runtime) => {
      test.concurrent('waits', () => forever())
      test.concurrent('cancels', async () => {
        await Promise.resolve()
        runtime.cancel('bail')
        await forever()
      })
    })
    expect(run.results.waits?.skipReason).toBe('cancelled')
    expect(run.results.cancels?.skipReason).toBe('cancelled')
  })

  test('a lifecycle listener hears a cancelled test as skipped', async () => {
    const heard: string[] = []
    await runScript(
      ({ test }, _step, runtime) => {
        test('cancels', () => {
          runtime.cancel('bail')
        })
        test('after', () => {})
      },
      {},
      {
        lifecycle: (event) => {
          if (event.type === 'test-start' || event.type === 'test-skip') {
            heard.push(`${event.type} ${event.ref.name}`)
          }
        },
      },
    )
    expect(heard).toEqual(['test-start cancels', 'test-start after', 'test-skip after'])
  })

  test('outside a file it does nothing, and a cancel ends with its file', async () => {
    let files = 0
    const run = await runScript(({ test }, _step, runtime) => {
      files++
      // Only the first file cancels itself.
      if (files === 1) test('cancels', () => runtime.cancel('bail'))
      else test('cancels', () => {})
      test('after', () => {})
    })
    expect(run.results.after?.skipReason).toBe('cancelled')
    run.runtime.cancel('bail')
    const second = await run.runtime.runFile('/project/script.test.ts')
    expect(second.state).toBe('pass')
    const ends = eventsOf(run.events, 'test-end')
    expect(
      ends.slice(-2).map((event) => event.result.state),
      'the next file runs every test',
    ).toEqual(['pass', 'pass'])
  })
})
