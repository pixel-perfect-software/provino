// `provino/environment`: the test environments Provino ships, their options and their errors. The
// authoring API of a custom environment (`defineEnvironment`, `Environment` and its context types)
// is not public until a config can name one (D234); the engine keeps it internal.
export {
  HappyDomEnvironmentError,
  type HappyDomEnvironmentErrorCode,
  type HappyDomEnvironmentOptions,
  happyDomEnvironment,
} from '@provino/env-happy-dom'
export {
  JsdomEnvironmentError,
  type JsdomEnvironmentErrorCode,
  type JsdomEnvironmentOptions,
  jsdomEnvironment,
} from '@provino/env-jsdom'
export {
  NodeEnvironmentError,
  type NodeEnvironmentErrorCode,
  nodeEnvironment,
} from '@provino/env-node'
export type { EnvironmentOptionsMap } from '@provino/types'
