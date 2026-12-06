// The `module` builtin under `ModulePolicy.moduleBuiltin: 'registry'`: a class of the file
// registry's own over Node's `Module`, whose `createRequire` loads through that registry. The shape
// is jest-runtime 30.5.2's (`internals/cjsRequire.ts`, `CoreModuleProvider.getMockedModuleClass`,
// L232-L290), recorded by `module/module-builtin-class`.
import { Module as NodeModule } from 'node:module'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The id both of the builtin's specifiers (`module`, `node:module`) resolve to. */
export const MODULE_BUILTIN_ID = 'node:module'

/** Node hands every string with a `file:` scheme to the URL parser, which reads the scheme in any case. */
const FILE_URL = /^file:/i

/** Node's customization hooks, which would attach to the worker's own loader. */
const HOOK_REGISTRARS = ['register', 'registerHooks'] as const

/**
 * A class extending Node's `Module` with Node's enumerable statics copied onto it, `Module` pointing
 * at itself, a `createRequire` that gives `requireAt(filename)`, a `syncBuiltinESMExports` that does
 * nothing, and `register` and `registerHooks` that throw `hookText(name)` (left as Node's when it
 * answers `undefined`).
 */
export function registryModuleClass(
  requireAt: (filename: string) => NodeJS.Require,
  hookText: (name: string) => string | undefined,
): typeof NodeModule {
  const createRequire = (modulePath: string | URL): NodeJS.Require => {
    const filename =
      typeof modulePath === 'string'
        ? FILE_URL.test(modulePath)
          ? fileURLToPath(new URL(modulePath))
          : modulePath
        : fileURLToPath(modulePath)
    if (!isAbsolute(filename)) {
      throw Object.assign(
        new TypeError(
          `The argument 'filename' must be a file URL object, file URL string, or absolute path string. Received '${filename}'`,
        ),
        { code: 'ERR_INVALID_ARG_TYPE' },
      )
    }
    return requireAt(filename)
  }
  class Module extends NodeModule {}
  for (const [key, value] of Object.entries(NodeModule)) Reflect.set(Module, key, value)
  Reflect.set(Module, 'Module', Module)
  if ('createRequire' in NodeModule) Reflect.set(Module, 'createRequire', createRequire)
  if ('syncBuiltinESMExports' in NodeModule) {
    Reflect.set(Module, 'syncBuiltinESMExports', function syncBuiltinESMExports(): void {})
  }
  for (const name of HOOK_REGISTRARS) {
    const text = hookText(name)
    if (text === undefined || !(name in NodeModule)) continue
    Reflect.set(Module, name, function throwHooksUnsupported(): never {
      throw new Error(text)
    })
  }
  return Module
}
