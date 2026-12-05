// The matcher aliases Jest 30 removed (#14632), registered as Jest 29.7 registered them
// (`expect/build/spyMatchers.js` L1177-L1200, `toThrowMatchers.js` L119): each is the matcher it
// names, built with its own name, so a failure prints `.toBeCalled()` where Jest 29 did. Jest 30.5
// has none (calling one is V8's `is not a function`); this is Provino's leniency for a project
// written for Jest 29 (D249, DIVERGENCES DV242), not a Jest 30.5 value.
import {
  createToHaveBeenCalledMatcher,
  createToHaveBeenCalledTimesMatcher,
  createToHaveBeenCalledWithMatcher,
  createToHaveBeenLastCalledWithMatcher,
  createToHaveBeenNthCalledWithMatcher,
  createToHaveLastReturnedWithMatcher,
  createToHaveNthReturnedWithMatcher,
  createToHaveReturnedMatcher,
  createToHaveReturnedTimesMatcher,
  createToHaveReturnedWithMatcher,
} from './vendor/jest-expect/spyMatchers.ts'
import { createMatcher as createThrowMatcher } from './vendor/jest-expect/toThrowMatchers.ts'
import type { MatchersObject } from './vendor/jest-expect/types.ts'

/**
 * The eleven aliases, in Jest 29.7's order of registration.
 * @internal
 */
export function jest29AliasMatchers(): MatchersObject {
  return {
    lastCalledWith: createToHaveBeenLastCalledWithMatcher('lastCalledWith'),
    lastReturnedWith: createToHaveLastReturnedWithMatcher('lastReturnedWith'),
    nthCalledWith: createToHaveBeenNthCalledWithMatcher('nthCalledWith'),
    nthReturnedWith: createToHaveNthReturnedWithMatcher('nthReturnedWith'),
    toBeCalled: createToHaveBeenCalledMatcher('toBeCalled'),
    toBeCalledTimes: createToHaveBeenCalledTimesMatcher('toBeCalledTimes'),
    toBeCalledWith: createToHaveBeenCalledWithMatcher('toBeCalledWith'),
    toReturn: createToHaveReturnedMatcher('toReturn'),
    toReturnTimes: createToHaveReturnedTimesMatcher('toReturnTimes'),
    toReturnWith: createToHaveReturnedWithMatcher('toReturnWith'),
    toThrowError: createThrowMatcher('toThrowError'),
  }
}

/**
 * `toThrowError`'s promise form: Jest 29.7's `getPromiseMatcher` (`index.js` L88-L91) gave it the
 * one `toThrow` has, reading the settled value as the thrown one.
 * @internal
 */
export function jest29AliasPromiseMatchers(): MatchersObject {
  return { toThrowError: createThrowMatcher('toThrowError', true) }
}
