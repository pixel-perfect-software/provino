import { forEachModuleRef, isImportableLocation, isModuleRef } from '@provino/policy'
import type { NativeRuntimeRefs, SerializedProjectConfig } from '@provino/types'
import { ConfigError } from '../errors.ts'
import { describe, isRecord, isStringArray, messageOf } from './input.ts'

/** Whether a value is a plain `{ module: string, export: string }` and nothing else. */
function isRefShape(value: unknown): value is { readonly module: string; readonly export: string } {
  if (!isRecord(value) || Object.getPrototypeOf(value) !== Object.prototype) return false
  // The environment ref also carries `options`, and may carry `resolverOptions`.
  const extra = ['options', 'resolverOptions'].filter((key) => Object.hasOwn(value, key)).length
  if (Object.keys(value).length !== 2 + extra) return false
  return isModuleRef({ module: value.module, export: value.export })
}

/**
 * The worker imports a ref's `module` as it is (D21), so it must be an absolute path or a URL:
 * the same rule as the worker's (`isImportableLocation`). A bare or relative specifier would
 * resolve from the worker's own location, not the project's.
 */
function checkModule(module: string, path: string): void {
  if (isImportableLocation(module)) return
  throw new ConfigError(
    'CONFIG_INVALID',
    `${path}.module must be an absolute path or a URL such as a file: URL (got ${describe(module)}); a worker can't resolve a package specifier or a relative path`,
  )
}

/** Checks one ref at `path`. `ref` is a value from a dialect or the caller, so nothing is trusted. */
function checkRef(ref: unknown, path: string): void {
  if (!isRefShape(ref)) {
    throw new ConfigError(
      'CONFIG_INVALID',
      `${path} must be a { module, export } ref, since a function can't cross to a worker (got ${describe(ref)})`,
    )
  }
  checkModule(ref.module, path)
}

/**
 * Checks the caller's native runtime refs (D186) before they are used, each one whether or not the
 * project ends up using it (`globals` is used only under `globals: true`), so a bad ref from
 * `provino` fails every native project alike. Throws `CONFIG_INVALID` naming `native.<key>`.
 * @internal
 */
export function assertNativeRefs(native: NativeRuntimeRefs): void {
  // The caller is `provino`, but a library caller passes what it likes: nothing is trusted.
  const value: unknown = native
  if (!isRecord(value)) {
    throw new ConfigError(
      'CONFIG_INVALID',
      `native must be an object of refs (got ${describe(value)})`,
    )
  }
  checkRef(native.matcherTable, 'native.matcherTable')
  checkRef(native.moduleScope, 'native.moduleScope')
  checkRef(native.globals, 'native.globals')
  const snapshot: unknown = native.snapshot
  if (snapshot !== undefined) {
    if (!isRecord(snapshot)) {
      throw new ConfigError(
        'CONFIG_INVALID',
        `native.snapshot must be an object of refs (got ${describe(snapshot)})`,
      )
    }
    checkRef(snapshot.printer, 'native.snapshot.printer')
    if (snapshot.writer !== undefined) checkRef(snapshot.writer, 'native.snapshot.writer')
  }
  const hoist: unknown = native.hoist
  if (hoist !== undefined && (!isRecord(hoist) || typeof hoist.id !== 'string')) {
    throw new ConfigError(
      'CONFIG_INVALID',
      `native.hoist must be a hoist policy (got ${describe(hoist)})`,
    )
  }
  if (!isStringArray(native.modules) || native.modules.includes('')) {
    throw new ConfigError(
      'CONFIG_INVALID',
      `native.modules must be an array of non-empty module specifiers (got ${describe(native.modules)})`,
    )
  }
}

/**
 * What the policy walk stops at: a function (which can't cross, and which `serializePolicy` only
 * catches in plain objects), or any object holding both `module` and `export`, which is meant as
 * a ref and checked as one even when malformed.
 */
function isRefOrFunction(value: unknown): value is object {
  return (
    typeof value === 'function' ||
    (typeof value === 'object' && value !== null && 'module' in value && 'export' in value)
  )
}

/**
 * Checks that the finished worker config is something every worker can use, so a bad one is a
 * config error (exit 2) and not a failure in each worker (exit 1): every `{ module, export }` ref
 * in the policy, the globals and module-scope refs and the environment ref has a plain shape and an absolute
 * `module`, and the whole config survives `structuredClone`. Throws `CONFIG_INVALID` naming the
 * key path.
 * @internal
 */
export function assertWorkerConfig(config: Omit<SerializedProjectConfig, 'seed'>): void {
  forEachModuleRef(
    config.policy,
    'policy',
    (ref, path) => {
      if (typeof ref === 'function') {
        throw new ConfigError(
          'CONFIG_INVALID',
          `${path} is a function, which can't cross to a worker; give it as a { module, export } ref`,
        )
      }
      checkRef(ref, path)
    },
    isRefOrFunction,
  )
  if (config.globals !== null) checkRef(config.globals, 'globals')
  if (config.moduleScope !== null) checkRef(config.moduleScope, 'moduleScope')
  checkRef(config.environment, 'environment')
  config.loader.transform?.rules.forEach((rule, index) => {
    checkRef(rule.transformer, `loader.transform.rules[${index}].transformer`)
  })
  if (config.loader.moduleHost !== undefined) {
    checkRef(config.loader.moduleHost.factory, 'loader.moduleHost.factory')
  }
  try {
    structuredClone(config)
  } catch (cause) {
    throw new ConfigError(
      'CONFIG_INVALID',
      `the worker config can't be cloned to a worker: ${messageOf(cause)}`,
      { cause },
    )
  }
}
