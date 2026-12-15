// The transform service's messages cross a port or a pipe, so every one is clone-safe; the client
// that carries them is behaviour and is not.
import type {
  CloneSafe,
  TransformServiceClient,
  TransformServiceReply,
  TransformServiceRequest,
} from '@provino/types'
import { expectTypeOf } from 'expect-type'

declare function send<T>(value: T & CloneSafe<T>): void

expectTypeOf<TransformServiceRequest>().toExtend<CloneSafe<TransformServiceRequest>>()
expectTypeOf<TransformServiceReply>().toExtend<CloneSafe<TransformServiceReply>>()
expectTypeOf<TransformServiceClient>().not.toExtend<CloneSafe<TransformServiceClient>>()

// A request narrows by `kind`.
declare const request: TransformServiceRequest
if (request.kind === 'transform') expectTypeOf(request.key).toEqualTypeOf<string | null>()
// @ts-expect-error a `forget` request has no source
void (request.kind === 'forget' ? request.source : '')

// A message with a function-valued field cannot be sent.
declare const withFunction: Extract<TransformServiceRequest, { kind: 'forget' }> & {
  readonly done: () => void
}
// @ts-expect-error a function does not cross a thread
send(withFunction)
// @ts-expect-error a reply is not a request
const wrong: TransformServiceReply = { kind: 'forget', service: 'a', paths: [] }
void wrong
