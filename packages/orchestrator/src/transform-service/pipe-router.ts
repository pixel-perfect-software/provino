// The coordinator's end of a fork's transform pipe: frames in, each routed by its `service` to that
// service's endpoint, the reply framed back. A fork has one request in flight, so replies need no
// ids; requests are served in order. The main thread never waits here: an endpoint answers through
// a promise.
import type { Duplex } from 'node:stream'
import { createFrameDecoder, encodeFrame } from '@provino/rpc'
import type { TransformServiceReply, TransformServiceRequest } from '@provino/types'

/**
 * What a service offers the router: the answer to a request, a promise for it, or `null` for a
 * request with no reply (`forget`).
 * @internal
 */
export interface PipeEndpoint {
  serve(
    request: TransformServiceRequest,
  ): TransformServiceReply | Promise<TransformServiceReply> | null
}

/**
 * Options of {@link routeTransformPipe}.
 * @internal
 */
export interface PipeRouterOptions {
  /** The parent end of the fork's extra stdio pipe. */
  readonly stream: Duplex
  /** The endpoint of a service by its name, or `undefined` for one the run does not know. */
  readonly endpoint: (service: string) => PipeEndpoint | undefined
}

/**
 * Routes a fork's frames until its pipe closes. The returned function stops it and closes the pipe.
 * @internal
 */
export function routeTransformPipe(options: PipeRouterOptions): () => void {
  const { stream, endpoint } = options
  const decoder = createFrameDecoder()
  let queue: Promise<void> = Promise.resolve()
  let closed = false

  const send = (reply: TransformServiceReply): void => {
    if (closed || stream.destroyed || !stream.writable) return
    stream.write(encodeFrame(reply))
  }
  const fail = (reason: string): void => {
    send({ kind: 'unavailable', reason })
  }

  async function serve(request: unknown): Promise<void> {
    const parsed = asRequest(request)
    if (parsed === null) return fail('the transform service got a request it cannot read')
    const target = endpoint(parsed.service)
    if (target === undefined) return fail(`no transform service is running for ${parsed.service}`)
    try {
      const reply = await target.serve(parsed)
      if (reply !== null) send(reply)
    } catch (error) {
      fail(
        `the transform service failed (${error instanceof Error ? error.message : String(error)})`,
      )
    }
  }

  const onData = (chunk: Buffer): void => {
    let requests: unknown[]
    try {
      requests = decoder.push(chunk)
    } catch (error) {
      fail(`the transform pipe broke the protocol (${(error as Error).message})`)
      stop()
      return
    }
    for (const request of requests) queue = queue.then(() => serve(request))
  }
  const stop = (): void => {
    if (closed) return
    closed = true
    stream.off('data', onData)
    stream.end()
  }
  // A child that died resets its end: nothing is left to answer.
  stream.on('error', () => {})
  stream.on('close', () => {
    closed = true
  })
  stream.on('data', onData)
  return stop
}

function asRequest(value: unknown): TransformServiceRequest | null {
  if (typeof value !== 'object' || value === null) return null
  const { kind, service } = value as { kind?: unknown; service?: unknown }
  if (typeof kind !== 'string' || typeof service !== 'string') return null
  return value as TransformServiceRequest
}
