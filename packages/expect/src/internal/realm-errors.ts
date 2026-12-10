// A file in a realm of its own (a vm context: the worker's `realm` tier). A failed assertion's error,
// its `matcherResult` and the matcher state are made of that realm's `Error` and `Object`, as a
// runner that evaluates `expect` in each file's context makes them. Each realm's parts are read
// once; a worker whose files share its realm never reaches any of it.
import type { MatcherResultError } from '../expect.ts'

/**
 * The built-ins of a file's own realm that `expect` makes its values of.
 * @public
 */
export interface ExpectRealm {
  readonly Error: ErrorConstructor
  readonly Object: ObjectConstructor
}

/** A class of the error a failed assertion throws under `errorShape: 'matcher-result'`. */
export type MatcherErrorClass = new (message?: string) => MatcherResultError

/** Gives `value` the prototype `objectPrototype` (a realm's `Object.prototype`), and returns it. */
export function rootedIn<T extends object>(objectPrototype: object, value: T): T {
  Object.setPrototypeOf(value, objectPrototype)
  return value
}

/** `made`, named `name` as a class literal of that name is (`name` own, read-only, configurable). */
export function namedClass<C extends abstract new (...args: never[]) => unknown>(
  name: string,
  made: C,
): C {
  Object.defineProperty(made, 'name', { value: name, configurable: true })
  return made
}

/** What a failure in one realm is made of, read once per realm. */
export interface RealmFailure {
  /** The failure's class: a subclass of the realm's `Error`, named as the worker's is. */
  readonly Class: MatcherErrorClass
  /** The realm's `Error`, whose `stackTraceLimit` making one reads. */
  readonly Error: ErrorConstructor
  /** The realm's `Object.prototype`: what a failure's `matcherResult` inherits from. */
  readonly objectPrototype: object
}

/** The parts of each realm's failures, and whether an error is one of them. */
export interface RealmFailures {
  of(realm: ExpectRealm): RealmFailure
  /** Whether `error` is a failure one of the realms made. */
  has(error: object): boolean
}

/** The realm failures of an `expect` whose own failure class is named `name`. */
export function realmFailures(name: string): RealmFailures {
  const realms = new WeakMap<ExpectRealm, RealmFailure>()
  /** The prototypes of the realms' classes: what tells a realm's failure from any other error. */
  const prototypes = new WeakSet<object>()
  return {
    of(realm) {
      let failure = realms.get(realm)
      if (failure === undefined) {
        const Base = realm.Error
        const Class: MatcherErrorClass = namedClass(
          name,
          class extends Base {
            // A field, not a declaration: every instance has it as an own key, as `MatcherResultError`.
            matcherResult: MatcherResultError['matcherResult']
          },
        )
        prototypes.add(Class.prototype)
        failure = { Class, Error: Base, objectPrototype: realm.Object.prototype }
        realms.set(realm, failure)
      }
      return failure
    },
    has: (error) => prototypes.has(Object.getPrototypeOf(error)),
  }
}
