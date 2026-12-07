// `drainNodeImmediates` (`node-immediates.ts`) over Node's own immediates.
import { getActiveResourcesInfo } from 'node:process'
import * as nodeTimers from 'node:timers'
import { describe, expect, test } from 'provino'
import { DRAIN_TURNS } from './file-work.ts'
import { drainNodeImmediates } from './node-immediates.ts'

describe('draining Node’s immediates', () => {
  test('takes at most a turn or two when none of the file’s is pending', async () => {
    // The runner's own macrotask yields may still be queued.
    expect(await drainNodeImmediates()).toBeLessThanOrEqual(2)
  })

  test('runs an immediate of node:timers, and the ones it queues, before it returns', async () => {
    const ran: string[] = []
    nodeTimers.setImmediate(() => {
      ran.push('first')
      nodeTimers.setImmediate(() => {
        ran.push('second')
        setImmediate(() => ran.push('third'))
      })
    })
    expect(await drainNodeImmediates()).toBeGreaterThan(0)
    expect(ran).toEqual(['first', 'second', 'third'])
  })

  test('a slow callback does not cut the drain short: what it queues runs too', async () => {
    const ran: string[] = []
    nodeTimers.setImmediate(() => {
      // A render, a collection or a starved CPU: well past any wall-clock bound.
      const until = performance.now() + 60
      while (performance.now() < until) {
        // Busy wait.
      }
      ran.push('slow')
      nodeTimers.setImmediate(() => ran.push('queued by the slow one'))
    })
    await drainNodeImmediates()
    expect(ran).toEqual(['slow', 'queued by the slow one'])
  })

  test('stops at the turn bound for a loop that never ends, and leaves the loop pending', async () => {
    let live = true
    const again = (): void => {
      if (live) nodeTimers.setImmediate(again)
    }
    nodeTimers.setImmediate(again)
    try {
      expect(await drainNodeImmediates()).toBe(DRAIN_TURNS)
      expect(getActiveResourcesInfo()).toContain('Immediate')
    } finally {
      live = false
      await new Promise((resolve) => nodeTimers.setImmediate(resolve))
    }
  })
})
