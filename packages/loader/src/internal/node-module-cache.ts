import Module from 'node:module'

/** The two objects of Node's `Module` that every `require` shares; user code may reassign either. */
interface NodeModuleInternals {
  _cache: NodeJS.Require['cache']
  _extensions: NodeJS.Require['extensions']
}

const internals = Module as unknown as NodeModuleInternals

/** Node's module cache (`Module._cache`), read live: `createRequire` reads it at call time too. */
export function nodeModuleCache(): NodeJS.Require['cache'] {
  return internals._cache
}

/** Node's extension table (`Module._extensions`), read live. */
export function nodeModuleExtensions(): NodeJS.Require['extensions'] {
  return internals._extensions
}
