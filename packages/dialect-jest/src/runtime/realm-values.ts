// At the worker's `realm` tier each test file runs in a vm context of its own, as Jest's do, and Jest
// evaluates `expect`, jest-circus and jest-mock's injected globals inside that context: its
// `expect`, `test`, `describe` and the hooks are `instanceof Function` there, and its asymmetric
// matchers `instanceof Object` (`realm/expect-values`). Provino builds one set per worker, in the
// worker's realm. So, for each realm file before it runs, the injected functions (and the
// functions hanging off them: `test.each`, `describe.only`, `expect.any`, ...) take the file's
// `Function.prototype`, and the vendored asymmetric matchers' base prototype takes its
// `Object.prototype`. Done once per file, so a call costs nothing; the methods those prototypes
// lend are the same built-ins, so nothing behaves differently. A worker at any other tier never
// calls it. The last realm file's prototypes stay until the next one's replace them, which the
// file's context outlives anyway (the runtime holds its test functions until the next file).
// `jest` is left alone: Jest's own `jest.fn()` is not `instanceof Function` in the file's context.
import { AsymmetricMatcher } from './vendor/jest-expect/asymmetricMatchers.ts'

/** The worker's own `Function.prototype`: what an injected function has until a realm file. */
const WORKER_FUNCTION_PROTOTYPE: object = Function.prototype

/**
 * Every function reachable from `roots` through own data properties, functions and plain objects
 * alike (`expect.not` holds functions too), whose prototype is the worker's `Function.prototype`.
 * Read once, while every prototype is still the worker's.
 */
function injectedFunctions(roots: readonly unknown[]): readonly object[] {
  const found: object[] = []
  const seen = new Set<object>()
  const visit = (value: unknown): void => {
    if ((typeof value !== 'function' && typeof value !== 'object') || value === null) return
    if (seen.has(value)) return
    seen.add(value)
    if (typeof value === 'function') {
      if (Object.getPrototypeOf(value) === WORKER_FUNCTION_PROTOTYPE) found.push(value)
    } else if (Object.getPrototypeOf(value) !== Object.prototype) {
      // Only plain objects are walked: a class instance is someone's state, not part of the API.
      return
    }
    for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
      // A getter is never run: it may build a value, or read the file running now.
      if ('value' in descriptor) visit(descriptor.value)
    }
  }
  for (const root of roots) visit(root)
  return found
}

/**
 * What `jestModuleScope` gives `onFileRealm`: sets the injected globals' prototypes (not `jest`)
 * and the asymmetric matchers' base to the file's realm. The functions are listed on the first
 * realm file, from `globals()`.
 */
export function rootInFileRealm(
  globals: () => Readonly<Record<string, unknown>>,
): (global: typeof globalThis) => void {
  let functions: readonly object[] | undefined
  return (global) => {
    functions ??= injectedFunctions(
      Object.entries(globals())
        .filter(([name]) => name !== 'jest')
        .map(([, value]) => value),
    )
    const functionPrototype: object = global.Function.prototype
    for (const fn of functions) Object.setPrototypeOf(fn, functionPrototype)
    Object.setPrototypeOf(AsymmetricMatcher.prototype, global.Object.prototype)
  }
}
