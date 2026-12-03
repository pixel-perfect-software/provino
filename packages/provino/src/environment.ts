/**
 * The names of the test environments Provino ships (`node`, `jsdom`, `happy-dom`) and the
 * options each takes. Types only.
 *
 * @remarks
 * A config names an environment by its string (`environment: 'jsdom'`) and passes its options
 * as `environmentOptions`, so importing this loads no environment.
 *
 * @packageDocumentation
 */
// `provino/environment`: the names of the test environments Provino ships and their options (D236).
// Types only: a config names an environment by its string (`environment: 'jsdom'`), so the
// environment objects and the errors their setup throws stay internal to the `env-*` packages, and
// `import 'provino/environment'` loads none of them. The authoring API of a custom environment is not
// public until a config can name one (D234).
export type { HappyDomEnvironmentOptions } from '@provino/env-happy-dom'
export type { JsdomEnvironmentOptions } from '@provino/env-jsdom'
export type { BuiltinEnvironmentName, EnvironmentOptionsMap } from '@provino/types'
