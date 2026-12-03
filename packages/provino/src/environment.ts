// `provino/environment`: the test environments Provino ships, their options and their errors. Each
// is typed by its name only (`BuiltinEnvironment`): a config names an environment by that string,
// and how an environment is built (`setup`, `prepare`, its realms) is the engine's. The authoring
// API of a custom environment is not public until a config can name one (D234).
import { happyDomEnvironment as happyDom } from '@provino/env-happy-dom'
import { jsdomEnvironment as jsdom } from '@provino/env-jsdom'
import { nodeEnvironment as node } from '@provino/env-node'
import type { BuiltinEnvironmentName } from '@provino/types'

export {
  HappyDomEnvironmentError,
  type HappyDomEnvironmentErrorCode,
  type HappyDomEnvironmentOptions,
} from '@provino/env-happy-dom'
export {
  JsdomEnvironmentError,
  type JsdomEnvironmentErrorCode,
  type JsdomEnvironmentOptions,
} from '@provino/env-jsdom'
export { NodeEnvironmentError, type NodeEnvironmentErrorCode } from '@provino/env-node'
export type { BuiltinEnvironmentName, EnvironmentOptionsMap } from '@provino/types'

/**
 * One of the environments Provino ships, as a config names it (`environment: 'jsdom'`). Its options
 * are `EnvironmentOptionsMap[Name]`, given as the config's `environmentOptions`.
 * @public
 */
export interface BuiltinEnvironment<Name extends BuiltinEnvironmentName = BuiltinEnvironmentName> {
  /** The name a config's `environment` key gives. */
  readonly name: Name
}

/**
 * The Node environment: test code sees the worker's own `globalThis`, put back after each file.
 * @public
 */
export const nodeEnvironment: BuiltinEnvironment<'node'> = node

/**
 * The jsdom environment: a window per test file, from the project's own `jsdom` install.
 * @public
 */
export const jsdomEnvironment: BuiltinEnvironment<'jsdom'> = jsdom

/**
 * The happy-dom environment: a window per test file, from the project's own `happy-dom` install.
 * @public
 */
export const happyDomEnvironment: BuiltinEnvironment<'happy-dom'> = happyDom
