// T5.12: a file's `RunFileOptions.signal` cancels it. The running test's signal is aborted and its
// pending body given up, and every test that has not started is skipped as `cancelled` (a
// test-level `bail`). This is Provino's own behaviour, so it has tests, not recordings.
import type { LifecycleEvent, TestContext } from '@provino/types'
import { describe, expect, test } from 'provino'
import type { FixtureTestApi } from '../collector/api.ts'
import { ctxFn, eventsOf, runScript, settle } from '../internal/test-support.ts'

const withContext = { firstArg: 'context' } as const
/** A body that never ends on its own. */
const forever = (): Promise<never> => new Promise<never>(() => {})

/** A file's signal, and the cancel that aborts it as the worker does (`Cancelled: bail`). */
function cancelling(): { readonly signal: AbortSignal; readonly cancel: () => void } {
  const controller = new AbortController()
  return {
    signal: controller.signal,
    cancel: () => controller.abort(new Error('Cancelled: bail')),
  }
}

/** A lifecycle listener that cancels the file at the first event of `type`. */
function cancelAt(
  type: LifecycleEvent['type'],
  cancel: () => void,
): (event: LifecycleEvent) => void {
  return (event) => {
    if (event.type === type) cancel()
  }
}

describe('a file cancelled through its signal', () => {
  test('gives up the running body, aborts its signal and skips what has not started', async () => {
    const { signal, cancel } = cancelling()
    let aborted: unknown
    const run = await runScript(
      ({ test, describe, beforeAll, afterAll, afterEach }, step) => {
        afterEach(() => step('afterEach'))
        afterAll(() => step('afterAll'))
        test('a', () => step('a'))
        test(
          'b',
          ctxFn(async (ctx) => {
            ctx.signal.addEventListener('abort', () => {
              aborted = ctx.signal.reason
            })
            cancel()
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
      { signal },
    )
    expect(run.trace).toEqual(['a', 'afterEach', 'afterEach', 'afterAll'])
    expect(run.states.b).toBe('skip')
    expect(run.results.b?.skipReason).toBe('cancelled')
    expect(run.errors.b).toEqual([])
    const reason = aborted as { code?: unknown; message?: unknown } | undefined
    expect(reason?.code).toBe('CORE_CANCELLED')
    expect(reason?.message, "the abort reason's message").toBe('Cancelled: bail')
    expect(run.results.c?.skipReason).toBe('cancelled')
    expect(run.states.d, 'a todo stays a todo').toBe('todo')
    expect(run.states['inner > e']).toBe('skip')
    expect(run.results['inner > e']?.skipReason).toBe('cancelled')
    expect(run.suites.inner?.state).toBe('skip')
    expect(run.states.a).toBe('pass')
    expect(run.file.state, 'nothing failed: the file passes with its skipped tests').toBe('pass')
  })

  test('a test that failed keeps its failure, and is not retried', async () => {
    const { signal, cancel } = cancelling()
    const run = await runScript(
      ({ test }, step) => {
        test('fails', { retry: 2 }, () => {
          step('attempt')
          cancel()
          throw new Error('boom')
        })
        test('later', () => step('later'))
      },
      {},
      { signal },
    )
    expect(run.trace).toEqual(['attempt'])
    expect(run.states.fails).toBe('fail')
    expect(run.errors.fails).toEqual(['boom'])
    expect(run.results.later?.skipReason).toBe('cancelled')
    expect(run.file.state).toBe('fail')
  })

  test('a deferred retry is not run after a cancel: the first failure stands', async () => {
    const { signal, cancel } = cancelling()
    const run = await runScript(
      ({ test }, step) => {
        test('fails', { retry: 2 }, () => {
          step('attempt')
          throw new Error('boom')
        })
        test('cancels', () => {
          step('cancels')
          cancel()
        })
      },
      { retry: { timing: 'deferred', keepEarlierErrors: true } },
      { signal },
    )
    expect(run.trace).toEqual(['attempt', 'cancels'])
    expect(run.states.fails).toBe('fail')
    expect(run.errors.fails).toEqual(['boom'])
    expect(run.results.fails?.retryErrors, 'no retry: nothing was kept from one').toEqual([])
    expect(run.states.cancels, 'a body that returned before the cancel took effect passed').toBe(
      'pass',
    )
  })

  test('a cancel while a retry waits to start keeps the failure, and starts no attempt', async () => {
    for (const timing of ['immediate', 'deferred'] as const) {
      const { signal, cancel } = cancelling()
      const run = await runScript(
        ({ test, beforeEach }, step) => {
          beforeEach(() => step('beforeEach'))
          test('fails', { retry: 2 }, () => {
            step('attempt')
            throw new Error('boom')
          })
        },
        { retry: { timing, keepEarlierErrors: true } },
        // The retry is announced, then its delay is waited: the cancel comes in between.
        { signal, lifecycle: cancelAt('test-retry', cancel) },
      )
      expect(run.trace, timing).toEqual(['beforeEach', 'attempt'])
      expect(run.states.fails, timing).toBe('fail')
      expect(run.errors.fails, timing).toEqual(['boom'])
      expect(run.results.fails?.retryErrors, timing).toEqual([])
    }
  })

  test('no repeat starts after a cancel, and the one that passed keeps its result', async () => {
    const { signal, cancel } = cancelling()
    const run = await runScript(
      ({ test }, step) => {
        test('repeats', { repeats: 2 }, () => {
          step('repeat')
          cancel()
        })
      },
      {},
      { signal },
    )
    expect(run.trace).toEqual(['repeat'])
    expect(run.states.repeats).toBe('pass')
  })

  test('a describe retry runs no other attempt: the cancelled one stands', async () => {
    const { signal, cancel } = cancelling()
    const run = await runScript(
      ({ describe, beforeAll, afterAll, test }, step, runtime) => {
        describe('block', () => {
          runtime.setDescribeRetry({ numRetries: 2 })
          beforeAll(() => step('beforeAll'))
          afterAll(() => step('afterAll'))
          test('fails', () => {
            step('fails')
            cancel()
            throw new Error('boom')
          })
          test('later', () => step('later'))
        })
      },
      {},
      { signal },
    )
    expect(run.trace).toEqual(['beforeAll', 'fails', 'afterAll'])
    expect(run.states['block > fails']).toBe('fail')
    expect(run.errors['block > fails']).toEqual(['boom'])
    expect(run.results['block > later']?.skipReason).toBe('cancelled')
  })

  test('a cancel while a describe retry waits keeps the attempt that failed', async () => {
    const { signal, cancel } = cancelling()
    const run = await runScript(
      ({ describe, beforeAll, test }, step, runtime) => {
        describe('block', () => {
          runtime.setDescribeRetry({ numRetries: 2 })
          beforeAll(() => step('beforeAll'))
          test('fails', () => {
            step('fails')
            throw new Error('boom')
          })
        })
      },
      {},
      { signal, lifecycle: cancelAt('suite-retry', cancel) },
    )
    expect(run.trace).toEqual(['beforeAll', 'fails'])
    expect(run.states['block > fails']).toBe('fail')
    expect(run.errors['block > fails']).toEqual(['boom'])
  })

  test('a cancelled test.fails body is skipped, not reversed into a failure', async () => {
    const { signal, cancel } = cancelling()
    const run = await runScript(
      ({ test }) => {
        test.fails('expected to fail', async () => {
          cancel()
          await forever()
        })
      },
      {},
      { signal },
    )
    expect(run.states['expected to fail']).toBe('skip')
    expect(run.results['expected to fail']?.skipReason).toBe('cancelled')
  })

  test('a hook that reads a fixture still runs after a cancel', async () => {
    const { signal, cancel } = cancelling()
    const run = await runScript(
      (api, step) => {
        const it = (api.test as FixtureTestApi).extend('late', async () => 'late')
        api.afterEach(
          ctxFn<TestContext & { late: string }>(({ late }) => step(`afterEach ${late}`)),
        )
        it('cancels', async () => {
          cancel()
          await forever()
        })
      },
      withContext,
      { signal },
    )
    expect(run.trace).toEqual(['afterEach late'])
    expect(run.results.cancels?.skipReason).toBe('cancelled')
  })

  test('a skipped test in a suite a cancel skips keeps its own reason', async () => {
    const plain = await runScript(({ describe, test }) => {
      describe('inner', () => {
        test.skip('skipped', () => {})
      })
    })
    const { signal, cancel } = cancelling()
    const run = await runScript(
      ({ describe, test }) => {
        test('cancels', () => cancel())
        describe('inner', () => {
          test.skip('skipped', () => {})
        })
      },
      {},
      { signal },
    )
    const own = plain.results['inner > skipped']?.skipReason
    expect(own).not.toBe('cancelled')
    expect(run.results['inner > skipped']?.skipReason).toBe(own)
  })

  test('a cancel before the file is collected skips every test, and no hook runs', async () => {
    const { signal, cancel } = cancelling()
    const run = await runScript(
      ({ test, beforeAll, afterAll }, step) => {
        beforeAll(() => step('beforeAll'))
        afterAll(() => step('afterAll'))
        test('a', () => step('a'))
      },
      {},
      // An environment that listens hears `file-setup` before the file loads.
      { signal, lifecycle: cancelAt('file-setup', cancel) },
    )
    expect(run.trace).toEqual([])
    expect(run.results.a?.skipReason).toBe('cancelled')
  })

  test('a file whose signal is already aborted runs nothing', async () => {
    const { signal, cancel } = cancelling()
    cancel()
    const run = await runScript(({ test }, step) => test('a', () => step('a')), {}, { signal })
    expect(run.trace).toEqual([])
    expect(run.results.a?.skipReason).toBe('cancelled')
  })

  test('a body waiting for a limiter slot does not start after a cancel', async () => {
    const { signal, cancel } = cancelling()
    const hold = Promise.withResolvers<void>()
    const run = await runScript(
      ({ describe, beforeAll, test }, step) => {
        // `d`'s hook takes a slot first, `e1`'s the other, and `e2`'s waits; `d`'s ends and its
        // slot goes to `e2`, so the body of `a` waits for one.
        describe.concurrent('d', () => {
          beforeAll(async () => {
            await settle()
            await settle()
          })
          test('a', () => step('a'))
        })
        describe.concurrent('e', () => {
          describe('e1', () => {
            beforeAll(() => hold.promise)
            test('e1 test', () => {})
          })
          describe('e2', () => {
            beforeAll(() => hold.promise)
            test('e2 test', () => {})
          })
        })
      },
      { maxConcurrency: 2 },
      {
        signal,
        lifecycle: (event) => {
          if (event.type !== 'fn-start' || event.ref.name !== 'a') return
          // Once the body has asked for its slot: cancel, then free the slots.
          void settle().then(() => {
            cancel()
            hold.resolve()
          })
        },
      },
    )
    expect(run.trace).toEqual([])
    expect(run.results['d > a']?.skipReason).toBe('cancelled')
  })

  test('the tests of a concurrent group still pending are given up too', async () => {
    const { signal, cancel } = cancelling()
    const run = await runScript(
      ({ test }) => {
        test.concurrent('waits', () => forever())
        test.concurrent('cancels', async () => {
          await Promise.resolve()
          cancel()
          await forever()
        })
      },
      {},
      { signal },
    )
    expect(run.results.waits?.skipReason).toBe('cancelled')
    expect(run.results.cancels?.skipReason).toBe('cancelled')
  })

  test('a lifecycle listener hears a cancelled test as skipped', async () => {
    const { signal, cancel } = cancelling()
    const heard: string[] = []
    await runScript(
      ({ test }) => {
        test('cancels', () => {
          cancel()
        })
        test('after', () => {})
      },
      {},
      {
        signal,
        lifecycle: (event) => {
          if (event.type === 'test-start' || event.type === 'test-skip') {
            heard.push(`${event.type} ${event.ref.name}`)
          }
        },
      },
    )
    expect(heard).toEqual(['test-start cancels', 'test-start after', 'test-skip after'])
  })

  test('the cancel ends with its file: the next file, with no signal, runs whole', async () => {
    const { signal, cancel } = cancelling()
    const run = await runScript(
      ({ test }) => {
        test('cancels', () => cancel())
        test('after', () => {})
      },
      {},
      { signal },
    )
    expect(run.results.after?.skipReason).toBe('cancelled')
    const second = await run.runtime.runFile('/project/script.test.ts')
    expect(second.state).toBe('pass')
    const ends = eventsOf(run.events, 'test-end')
    expect(
      ends.slice(-2).map((event) => event.result.state),
      'the next file runs every test',
    ).toEqual(['pass', 'pass'])
  })

  test('a signal that is not an AbortSignal fails the file before it is imported', async () => {
    const run = await runScript(
      ({ test }, step) => test('a', () => step('a')),
      {},
      {
        signal: {} as AbortSignal,
      },
    )
    expect(run.trace).toEqual([])
    expect(run.file.state).toBe('fail')
    expect(run.file.errors[0]?.message).toContain('Invalid signal')
  })
})

describe('a file signal under an environment that replaces the global AbortSignal', () => {
  // happy-dom puts its window's own `AbortSignal` on the global; the worker's signal stays Node's.
  test("is still taken as the file's signal, and cancels it", async () => {
    const { signal, cancel } = cancelling()
    const own = Object.getOwnPropertyDescriptor(globalThis, 'AbortSignal')
    Object.defineProperty(globalThis, 'AbortSignal', {
      configurable: true,
      writable: true,
      value: class WindowAbortSignal {},
    })
    try {
      const run = await runScript(
        ({ test }, step) => {
          test('a', () => {
            step('a')
            cancel()
          })
          test('b', () => step('b'))
        },
        {},
        { signal },
      )
      expect(run.file.errors).toEqual([])
      expect(run.trace).toEqual(['a'])
      expect(run.states.a).toBe('pass')
      expect(run.results.b?.skipReason).toBe('cancelled')
    } finally {
      if (own !== undefined) Object.defineProperty(globalThis, 'AbortSignal', own)
    }
  })

  // The Jest adapter's jsdom puts the window's own `AbortController` on the global as well.
  test("makes the file's and each attempt's signal with Node's AbortController, not the global's", async () => {
    const NodeAbortSignal = globalThis.AbortSignal
    const own = Object.getOwnPropertyDescriptor(globalThis, 'AbortController')
    Object.defineProperty(globalThis, 'AbortController', {
      configurable: true,
      writable: true,
      value: class WindowAbortController {
        readonly signal = { aborted: false, addEventListener() {}, removeEventListener() {} }
        abort(): void {}
      },
    })
    const seen: unknown[] = []
    try {
      const run = await runScript(({ test }) => {
        test(
          'a',
          ctxFn((ctx) => {
            seen.push(ctx.signal)
          }),
        )
      })
      expect(run.file.errors).toEqual([])
      expect(run.states.a).toBe('pass')
    } finally {
      if (own !== undefined) Object.defineProperty(globalThis, 'AbortController', own)
    }
    expect(seen).toHaveLength(1)
    expect(seen[0]).toBeInstanceOf(NodeAbortSignal)
  })
})
