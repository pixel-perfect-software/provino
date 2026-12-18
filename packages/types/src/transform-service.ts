// The messages between a worker's remote Jest transformer host and the transform service that
// runs the project's transformers (D305). Every member is plain data (`CloneSafe`), so a request
// or a reply crosses a port or a pipe as it is; a transformer's output does not cross at all, it
// goes through the transform cache directory (the hosted store) and the reply only says where to
// look.

/**
 * Which of Jest's two transform paths a request is for: `sync` is `process` and `getCacheKey`
 * (the CommonJS path), `async` is `processAsync` and `getCacheKeyAsync`.
 * @public
 */
export type TransformServiceMode = 'sync' | 'async'

/**
 * A request to the service. `service` names the transform setup (the host's `fingerprint`), so
 * one channel can carry several.
 * @public
 */
export type TransformServiceRequest =
  | {
      /** The transformers the setup loads as it starts (the unknown ones), and what that wrote. */
      readonly kind: 'ready'
      readonly service: string
    }
  | {
      /** The cache key the rule's own transformer gives (`getCacheKey`). */
      readonly kind: 'key'
      readonly service: string
      readonly filename: string
      readonly source: string
      readonly instrument: boolean
      readonly mode: TransformServiceMode
      /**
       * The worker's digest of the environment variables its keys read. A service whose own
       * environment differs answers `local`, so the file is made under the worker's environment.
       */
      readonly env?: string
    }
  | {
      /** Transforms the file and writes the result to the hosted store. */
      readonly kind: 'transform'
      readonly service: string
      readonly filename: string
      readonly source: string
      readonly instrument: boolean
      /** The key the worker got for the file, or `null` (the content is the key). */
      readonly key: string | null
      readonly mode: TransformServiceMode
      /** As for the `key` request. */
      readonly env?: string
    }
  | {
      /** The files changed: drop what the setup remembers about files. Has no reply. */
      readonly kind: 'forget'
      readonly service: string
      readonly paths: readonly string[]
    }

/**
 * How one transformer failed to load: the codes `@provino/transform` gives it today.
 * @public
 */
export interface TransformServiceLoadFailure {
  readonly ok: false
  readonly code: 'TRANSFORM_TRANSFORMER_LOAD_FAILED' | 'TRANSFORM_TRANSFORMER_INVALID'
  readonly message: string
}

/**
 * What a rule's load did: `ok`, or why it failed. One entry per rule, in the setup's order.
 * @public
 */
export type TransformServiceLoad =
  | {
      readonly ok: true
      /**
       * Set when the transformer's factory is asynchronous (or its module can't be `require`d): a
       * worker that has to run it itself loads it with the asynchronous loader before it starts.
       */
      readonly async?: true
    }
  | TransformServiceLoadFailure

/**
 * A reply from the service. A reply to a `key` or `transform` request carries `workMs`: the
 * milliseconds the service spent on that request, from starting it to answering. A worker takes it
 * from the time the request took to learn how long the request waited. A peer that sends none is
 * tolerated, and its replies count as no wait.
 * @public
 */
export type TransformServiceReply =
  | {
      readonly kind: 'ready'
      readonly loads: readonly TransformServiceLoad[]
      /**
       * What the loads wrote to `process.env`: a variable's new value, or `null` for one they
       * removed. The worker sets it as the loads would have in its own process.
       */
      readonly envDelta: { readonly [name: string]: string | null }
    }
  | { readonly kind: 'key'; readonly key: string | null; readonly workMs?: number }
  /** The result is in the hosted store. */
  | { readonly kind: 'done'; readonly workMs?: number }
  /** The transformer threw. `isError` is false for a thrown string or other non-error. */
  | {
      readonly kind: 'threw'
      readonly isError: boolean
      readonly name: string | null
      readonly message: string
      readonly workMs?: number
    }
  /** A failure with a code of its own (an invalid transformer or return value). */
  | {
      readonly kind: 'error'
      readonly code:
        | 'TRANSFORM_TRANSFORMER_LOAD_FAILED'
        | 'TRANSFORM_TRANSFORMER_INVALID'
        | 'TRANSFORM_UNSUPPORTED_FILE'
      readonly message: string
      readonly workMs?: number
    }
  /** The rule's transformer must run in the worker's own realm: load and call it there. */
  | { readonly kind: 'run-here'; readonly workMs?: number }
  /**
   * The worker transforms this one file itself, and goes on asking the service for the others: the
   * service's environment differs from the worker's, or it could not store what it made.
   */
  | { readonly kind: 'local'; readonly workMs?: number }
  /** The service is gone or broke the protocol: every later request goes to the worker's own host. */
  | { readonly kind: 'unavailable'; readonly reason: string }

/**
 * What a worker's remote host asks the service through. A real client blocks until the reply (the
 * worker's `require` is synchronous), so it answers a synchronous call with the reply itself; an
 * in-process one may answer an `async` call with a promise.
 * @public
 */
export interface TransformServiceClient {
  request(request: TransformServiceRequest): TransformServiceReply | Promise<TransformServiceReply>
}
