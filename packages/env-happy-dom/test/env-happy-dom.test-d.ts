import {
  HappyDomEnvironmentError,
  type HappyDomEnvironmentErrorCode,
  type HappyDomEnvironmentOptions,
  happyDomEnvironment,
} from '@provino/env-happy-dom'
import type { Environment } from '@provino/types'
import { expectTypeOf } from 'expect-type'

expectTypeOf(happyDomEnvironment).toEqualTypeOf<
  Environment<'happy-dom', HappyDomEnvironmentOptions>
>()
expectTypeOf<HappyDomEnvironmentOptions>().toHaveProperty('url')
expectTypeOf(
  new HappyDomEnvironmentError('ENV_HAPPY_DOM_NOT_INSTALLED', 'x').code,
).toEqualTypeOf<HappyDomEnvironmentErrorCode>()

// @ts-expect-error not a code
new HappyDomEnvironmentError('ENV_NOPE', 'x')
// @ts-expect-error happy-dom takes no `html`
const bad: HappyDomEnvironmentOptions = { html: '<p>' }
void bad
