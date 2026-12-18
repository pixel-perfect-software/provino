import { describe, expect, it } from 'provino'
import { FORK_QUEUE_BUDGET_MS, transformChannelsFrom } from './transform-client.ts'

describe('the queue budget a worker is handed', () => {
  it('goes to a fork, which is a process of its own', () => {
    expect(transformChannelsFrom({ fd: 4 })?.queueBudgetMs).toBe(FORK_QUEUE_BUDGET_MS)
  })

  it('goes to no thread or inline worker', () => {
    const channels = transformChannelsFrom({ services: [], hostedDir: '/cache' })
    expect(channels).toBeDefined()
    expect(channels?.queueBudgetMs).toBeUndefined()
    expect(channels?.hostedDir).toBe('/cache')
  })
})
