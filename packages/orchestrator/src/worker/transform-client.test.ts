import { describe, expect, it } from 'provino'
import { transformChannelsFrom } from './transform-client.ts'

describe('the queue budget a worker is handed', () => {
  it('goes to a fork, which is a process of its own', () => {
    expect(typeof transformChannelsFrom({ fd: 4 })?.queueBudgetMs).toBe('number')
  })

  it('goes to no thread or inline worker', () => {
    const channels = transformChannelsFrom({ services: [], hostedDir: '/cache' })
    expect(channels).toBeDefined()
    expect(channels?.queueBudgetMs).toBeUndefined()
    expect(channels?.hostedDir).toBe('/cache')
  })
})
