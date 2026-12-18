// What a worker is handed to reach the transform services: the blocking clients themselves are
// `@provino/rpc`'s, shared with the coordinator's end.
import type { MessagePort } from 'node:worker_threads'
import { createPipeClient, createPortClient, routeByService } from '@provino/rpc'
import type { TransformServiceClient } from '@provino/types'

/**
 * What a worker is handed to reach the transform services (transport-level, never in a
 * `WorkerInit`): a port and signal per service (a thread or the inline worker), or one pipe
 * descriptor (a fork).
 * @internal
 */
export interface TransformChannels {
  readonly client: TransformServiceClient
  /** Where the services put what they make when the project has no transform cache. */
  readonly hostedDir?: string
  /**
   * Set for a fork only: how long a rule's requests may wait on the service in all before the
   * worker loads that rule's transformer itself. A thread or inline worker has none.
   */
  readonly queueBudgetMs?: number
}

/**
 * The wait a forked worker puts up with, summed per rule, before it transforms that rule's files
 * itself. A fork is a process of its own, so a second load of a transformer there is safe; a thread
 * is not (a native transformer can crash when a second thread loads it after the first exited).
 * @internal
 */
export const FORK_QUEUE_BUDGET_MS = 100

/**
 * The client for what the transport handed `main`: `undefined` when it handed none (no service runs,
 * a native project, Windows forks). A thread's or inline worker's `channels` is `{ services, hostedDir? }`; a
 * fork's is `{ fd, hostedDir? }`.
 * @internal
 */
export function transformChannelsFrom(channels: unknown): TransformChannels | undefined {
  if (typeof channels !== 'object' || channels === null) return undefined
  const given = channels as {
    services?: unknown
    fd?: unknown
    hostedDir?: unknown
  }
  const hosted = typeof given.hostedDir === 'string' ? { hostedDir: given.hostedDir } : {}
  if (typeof given.fd === 'number') {
    return {
      client: createPipeClient({ fd: given.fd }),
      queueBudgetMs: FORK_QUEUE_BUDGET_MS,
      ...hosted,
    }
  }
  if (!Array.isArray(given.services)) return undefined
  const clients = new Map<string, TransformServiceClient>()
  for (const entry of given.services as readonly {
    service: string
    port: MessagePort
    signal: Int32Array
  }[]) {
    clients.set(entry.service, createPortClient({ port: entry.port, signal: entry.signal }))
  }
  return { client: routeByService(clients), ...hosted }
}
