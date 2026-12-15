// The run-time helpers legacy decorators (`experimentalDecorators`) need, written here so no
// package has to be installed for them. Oxc's default is to import them from
// `@oxc-project/runtime/helpers/*`; `inline.ts` replaces each import with one of these. They
// follow the contract of TypeScript's decorator emit as the language documents it (a decorator
// list applied last to first, `Reflect.decorate` and `Reflect.metadata` used when the
// reflect-metadata polyfill provides them) and are not copies of anyone's source.

/** The helpers Oxc imports for legacy decorators. */
export type DecoratorHelper = 'decorate' | 'decorateMetadata' | 'decorateParam'

interface HelperSource {
  readonly params: string
  /** One line: no newline, no line comment. */
  readonly body: string
}

const REFLECT_HAS = (method: string): string =>
  `typeof Reflect === "object" && Reflect !== null && typeof Reflect[${JSON.stringify(method)}] === "function"`

/**
 * What each helper is. `decorate(decorators, target, key?, descriptor?)` is told what it decorates
 * by how many arguments it gets: two is a class (the result replaces it), four a member (a `null`
 * descriptor is read from the target first, and a result is defined back on it), three a member
 * with no descriptor.
 */
export const DECORATOR_HELPERS: Readonly<Record<DecoratorHelper, HelperSource>> = {
  decorate: {
    params: 'decorators, target, key, descriptor',
    body: [
      'var argc = arguments.length;',
      'if (argc > 3 && descriptor === null) descriptor = Object.getOwnPropertyDescriptor(target, key);',
      'var result = argc < 3 ? target : descriptor;',
      `if (${REFLECT_HAS('decorate')}) result = Reflect.decorate(decorators, target, key, descriptor);`,
      'else for (var index = decorators.length - 1; index >= 0; index--) {',
      'var decorator = decorators[index];',
      'if (!decorator) continue;',
      'var next = argc < 3 ? decorator(result) : argc > 3 ? decorator(target, key, result) : decorator(target, key);',
      'if (next) result = next;',
      '}',
      'if (argc > 3 && result) Object.defineProperty(target, key, result);',
      'return result;',
    ].join(' '),
  },
  decorateMetadata: {
    params: 'key, value',
    body: `if (${REFLECT_HAS('metadata')}) return Reflect.metadata(key, value);`,
  },
  decorateParam: {
    params: 'index, decorator',
    body: 'return function (target, key) { decorator(target, key, index); };',
  },
}

/** `name`'s helper as a one-line function declaration called `local`. */
export function helperDeclaration(name: DecoratorHelper, local: string): string {
  const { params, body } = DECORATOR_HELPERS[name]
  return `function ${local}(${params}) { ${body} }`
}

export function isDecoratorHelper(name: string): name is DecoratorHelper {
  return Object.hasOwn(DECORATOR_HELPERS, name)
}
