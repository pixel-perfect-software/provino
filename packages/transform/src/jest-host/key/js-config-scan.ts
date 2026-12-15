// A JavaScript-evaluated config (`babel.config.js`, `.babelrc.js`, a ts-jest AST transformer, a local
// Babel plugin) is never run to key a file. Its inputs are read from its text instead: the file itself,
// the files it requires or imports (transitively: a relative one, an absolute one, and a package that
// resolves outside `node_modules`, such as a workspace link), the relative paths its string literals
// name that exist, the Babel plugins, presets and `extends` it names, and the environment variables it
// reads by name (`process.env.X`, `process.env['X']`). Anything a scan can't follow declines: another
// use of `process`, a computed `require` or `import()`, `module.require`, `createRequire`, a read of the
// file system, a specifier that doesn't resolve. A package inside `node_modules` is its version and real
// path: its content is the lockfile's (`prepareCache` wipes the cache when it changes).
import { builtinModules } from 'node:module'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { walk } from 'oxc-walker'
import { parseSync } from '../../internal/parse-sync.ts'
import { type Declined, declined, type InputList, type KeyContext } from './context.ts'

const SCRIPT_EXTENSIONS = ['.js', '.cjs', '.mjs', '.ts', '.cts', '.mts', '.jsx', '.tsx']
const BUILTINS = new Set(builtinModules)
const FILE_SYSTEM = new Set(['fs', 'fs/promises'])
const PROCESS = new Set(['process'])

/** The file a local specifier names, probing the extensions `require` would, or `null`. */
export function resolveLocalFile(ctx: KeyContext, base: string): string | null {
  const candidates = [
    base,
    ...SCRIPT_EXTENSIONS.map((extension) => `${base}${extension}`),
    `${base}.json`,
    ...SCRIPT_EXTENSIONS.map((extension) => join(base, `index${extension}`)),
  ]
  return candidates.find((candidate) => ctx.readText(candidate) !== null) ?? null
}

/** Whether `path` names a script a config scan reads (`.js`, `.cjs`, `.mjs`, `.ts`, `.cts`, `.mts`, `.jsx`, `.tsx`). */
export function isScriptFile(path: string): boolean {
  return SCRIPT_EXTENSIONS.some((extension) => path.endsWith(extension))
}

/** The specifier a module reference names when it is a string literal; `null` for anything else. */
export function specifierOf(node: { readonly type: string } | null | undefined): string | null {
  if (node?.type !== 'Literal') return null
  const value: unknown = Reflect.get(node, 'value')
  return typeof value === 'string' ? value : null
}

/**
 * Finds the local script `base` names (probing the extensions `require` would) and scans it into
 * `inputs`. A file that isn't there declines with `missing`.
 */
export function scanLocalFile(
  ctx: KeyContext,
  base: string,
  inputs: InputList,
  missing: string,
): Declined | null {
  const found = resolveLocalFile(ctx, base)
  return found === null ? declined(missing) : scanJsConfig(ctx, found, inputs)
}

export function insideNodeModules(path: string): boolean {
  return path.split(/[\\/]/).includes('node_modules')
}

/**
 * Records a file a specifier resolved to. Inside `node_modules` it is the real path and the package's
 * version; anywhere else (a local file, a workspace link) its content is an input and a script is
 * scanned like a config.
 */
export function recordResolved(
  ctx: KeyContext,
  inputs: InputList,
  label: string,
  resolved: string,
  seen: Set<string>,
): Declined | null {
  const real = ctx.realpath(resolved)
  if (insideNodeModules(real)) {
    inputs.value(`dependency:${label}`, `${real}@${ctx.nearestPackage(real)?.version ?? ''}`)
    return null
  }
  return scanJsConfig(ctx, real, inputs, seen)
}

/** A Babel config name, as its `standardizeName` makes it (@babel/core `config/files/plugins.js`). */
export function standardizeBabelName(type: 'plugin' | 'preset', name: string): string {
  if (isAbsolute(name)) return name
  const isPreset = type === 'preset'
  return name
    .replace(
      isPreset ? /^(?!@|module:|[^/]+\/|babel-preset-)/ : /^(?!@|module:|[^/]+\/|babel-plugin-)/,
      `babel-${type}-`,
    )
    .replace(
      isPreset ? /^(@babel\/)(?!preset-|[^/]+\/)/ : /^(@babel\/)(?!plugin-|[^/]+\/)/,
      `$1${type}-`,
    )
    .replace(
      isPreset
        ? /^(@(?!babel\/)[^/]+\/)(?![^/]*babel-preset(?:-|\/|$)|[^/]+\/)/
        : /^(@(?!babel\/)[^/]+\/)(?![^/]*babel-plugin(?:-|\/|$)|[^/]+\/)/,
      `$1babel-${type}-`,
    )
    .replace(/^(@(?!babel$)[^/]+)$/, `$1/babel-${type}`)
    .replace(/^module:/, '')
}

/** A plugin or preset a Babel config names, resolved from `dir` as Babel does, and recorded. */
export function recordBabelItem(
  ctx: KeyContext,
  inputs: InputList,
  type: 'plugin' | 'preset',
  name: string,
  dir: string,
  seen: Set<string>,
): Declined | null {
  const standard = standardizeBabelName(type, name)
  const resolved = isAbsolute(standard) ? standard : ctx.resolveRequire(standard, dir)
  if (resolved === null || ctx.readText(resolved) === null) {
    return declined(`the Babel ${type} ${name} cannot be resolved from ${dir}`)
  }
  return recordResolved(ctx, inputs, `${type}:${name}@${dir}`, resolved, seen)
}

/** A Babel `extends` entry, resolved from `dir` (an absolute one as it is). */
export function resolveBabelExtends(ctx: KeyContext, name: string, dir: string): string | null {
  return isAbsolute(name) ? name : ctx.resolveRequire(name, dir)
}

interface Ref {
  readonly kind: 'plugin' | 'preset' | 'extends'
  readonly name: string
}

function keyName(node: { key: unknown; computed: boolean }): string | null {
  const key = node.key
  if (typeof key !== 'object' || key === null) return null
  const type: unknown = Reflect.get(key, 'type')
  if (type === 'Identifier' && !node.computed) {
    const name: unknown = Reflect.get(key, 'name')
    return typeof name === 'string' ? name : null
  }
  if (type === 'Literal') {
    const value: unknown = Reflect.get(key, 'value')
    return typeof value === 'string' ? value : null
  }
  return null
}

/**
 * Records `entry` and what it reads into `inputs`. Returns a decline, or `null` when every input
 * was found.
 */
export function scanJsConfig(
  ctx: KeyContext,
  entry: string,
  inputs: InputList,
  seen: Set<string> = new Set(),
): Declined | null {
  if (seen.has(entry)) return null
  seen.add(entry)
  const text = inputs.file(entry)
  if (text === null) return declined(`${entry} cannot be read`)
  if (!isScriptFile(entry)) return null
  const parsed = parseSync(entry, text, { sourceType: 'unambiguous' })
  if (parsed.errors.length > 0) return declined(`${entry} does not parse`)
  const directory = dirname(entry)
  const follow: { specifier: string; viaImport: boolean }[] = []
  const paths: string[] = []
  const refs: Ref[] = []
  let failure: Declined | null = null
  const fail = (reason: string): void => {
    failure ??= declined(reason)
  }
  const collect = (kind: 'plugin' | 'preset', value: unknown, key: string): void => {
    if (typeof value !== 'object' || value === null) {
      fail(`${entry} sets ${key} to a value a scan can't read`)
      return
    }
    const type: unknown = Reflect.get(value, 'type')
    if (type === 'ConditionalExpression') {
      collect(kind, Reflect.get(value, 'consequent'), key)
      collect(kind, Reflect.get(value, 'alternate'), key)
    } else if (type === 'LogicalExpression') {
      collect(kind, Reflect.get(value, 'left'), key)
      collect(kind, Reflect.get(value, 'right'), key)
    } else if (type === 'ArrayExpression') {
      const elements: unknown = Reflect.get(value, 'elements')
      if (!Array.isArray(elements)) {
        fail(`${entry} sets ${key} to a value a scan can't read`)
        return
      }
      for (const element of elements) {
        if (typeof element !== 'object' || element === null) continue
        const elementType: unknown = Reflect.get(element, 'type')
        if (elementType === 'SpreadElement') {
          fail(`${entry} spreads into ${key}`)
          return
        }
        const item: unknown = elementType === 'ArrayExpression' ? firstOf(element) : element
        if (typeof item !== 'object' || item === null) continue
        if (Reflect.get(item, 'type') === 'Literal') {
          const name: unknown = Reflect.get(item, 'value')
          if (typeof name === 'string') refs.push({ kind, name })
        }
      }
    } else fail(`${entry} sets ${key} to a value a scan can't read`)
  }
  walk(parsed.program, {
    enter(node, parent) {
      switch (node.type) {
        case 'Identifier': {
          const { name } = node
          const isMemberName =
            parent?.type === 'MemberExpression' && parent.property === node && !parent.computed
          const isKey =
            parent?.type === 'Property' &&
            parent.key === node &&
            !parent.computed &&
            !parent.shorthand
          if (isMemberName || isKey) return
          if (name === 'process') {
            const isEnvAccess =
              parent?.type === 'MemberExpression' &&
              parent.object === node &&
              !parent.computed &&
              parent.property.type === 'Identifier' &&
              parent.property.name === 'env'
            if (!isEnvAccess)
              fail(`${entry} uses \`process\` other than reading \`process.env.NAME\``)
          } else if (name === 'globalThis' || name === 'global') {
            fail(`${entry} reads \`${name}\`, which can reach \`process\``)
          } else if (name === 'createRequire') {
            fail(`${entry} uses createRequire`)
          } else if (name === 'require') {
            const called = parent?.type === 'CallExpression' && parent.callee === node
            const resolved =
              parent?.type === 'MemberExpression' &&
              parent.object === node &&
              !parent.computed &&
              parent.property.type === 'Identifier' &&
              parent.property.name === 'resolve'
            if (!called && !resolved) fail(`${entry} uses \`require\` as a value`)
          }
          return
        }
        case 'MemberExpression': {
          const { object, property } = node
          if (
            object.type === 'Identifier' &&
            object.name === 'module' &&
            ((!node.computed && property.type === 'Identifier' && property.name === 'require') ||
              (node.computed && property.type === 'Literal' && property.value === 'require'))
          ) {
            fail(`${entry} uses module.require`)
            return
          }
          const isProcessEnv =
            object.type === 'Identifier' &&
            object.name === 'process' &&
            !node.computed &&
            property.type === 'Identifier' &&
            property.name === 'env'
          if (!isProcessEnv) return
          if (parent?.type === 'MemberExpression' && parent.object === node) {
            if (!parent.computed && parent.property.type === 'Identifier') {
              inputs.env(parent.property.name)
            } else if (
              parent.computed &&
              parent.property.type === 'Literal' &&
              typeof parent.property.value === 'string'
            ) {
              inputs.env(parent.property.value)
            } else {
              fail(`${entry} reads the environment by a computed name`)
            }
          } else {
            fail(`${entry} uses \`process.env\` as a whole`)
          }
          return
        }
        case 'CallExpression': {
          const { callee } = node
          const isRequire = callee.type === 'Identifier' && callee.name === 'require'
          const isResolve =
            callee.type === 'MemberExpression' &&
            !callee.computed &&
            callee.object.type === 'Identifier' &&
            callee.object.name === 'require' &&
            callee.property.type === 'Identifier' &&
            callee.property.name === 'resolve'
          if (!isRequire && !isResolve) return
          const specifier = specifierOf(node.arguments[0])
          if (specifier !== null) follow.push({ specifier, viaImport: false })
          else fail(`${entry} ${isResolve ? 'resolves' : 'requires'} a computed specifier`)
          return
        }
        case 'ImportExpression': {
          const specifier = specifierOf(node.source)
          if (specifier !== null) follow.push({ specifier, viaImport: true })
          else fail(`${entry} imports a computed specifier`)
          return
        }
        case 'ImportDeclaration':
        case 'ExportAllDeclaration': {
          follow.push({ specifier: node.source.value, viaImport: true })
          return
        }
        case 'ExportNamedDeclaration': {
          if (node.source !== null) follow.push({ specifier: node.source.value, viaImport: true })
          return
        }
        case 'Property': {
          const key = keyName(node)
          if (key === 'plugins') collect('plugin', node.value, key)
          else if (key === 'presets') collect('preset', node.value, key)
          else if (
            key === 'extends' &&
            node.value.type === 'Literal' &&
            typeof node.value.value === 'string'
          ) {
            refs.push({ kind: 'extends', name: node.value.value })
          }
          return
        }
        case 'Literal': {
          if (
            typeof node.value === 'string' &&
            (node.value.startsWith('./') || node.value.startsWith('../'))
          ) {
            paths.push(node.value)
          }
        }
      }
    },
  })
  if (failure !== null) return failure
  const followed = new Set<string>()
  for (const { specifier, viaImport } of follow) {
    const bare = specifier.startsWith('node:') ? specifier.slice(5) : specifier
    if (specifier.startsWith('node:') || BUILTINS.has(specifier)) {
      if (FILE_SYSTEM.has(bare)) return declined(`${entry} reads the file system (${specifier})`)
      if (PROCESS.has(bare))
        return declined(`${entry} uses \`process\` other than reading \`process.env.NAME\``)
      continue
    }
    if (specifier.startsWith('.') || isAbsolute(specifier)) {
      const found = resolveLocalFile(ctx, resolve(directory, specifier))
      if (found === null) return declined(`${entry} requires ${specifier}, which cannot be found`)
      followed.add(found)
      continue
    }
    const resolved =
      ctx.resolveRequire(specifier, directory) ??
      (viaImport ? ctx.resolveBare(specifier, entry) : null)
    if (resolved === null) {
      return declined(`${entry} requires ${specifier}, which cannot be resolved`)
    }
    const failed = recordResolved(ctx, inputs, `${specifier}@${directory}`, resolved, seen)
    if (failed !== null) return failed
  }
  for (const found of [...followed].sort()) {
    const inner = scanJsConfig(ctx, found, inputs, seen)
    if (inner !== null) return inner
  }
  for (const { kind, name } of refs) {
    if (kind === 'extends') {
      const resolved = resolveBabelExtends(ctx, name, directory)
      if (resolved === null) return declined(`${entry} extends ${name}, which cannot be resolved`)
      const failed = recordResolved(ctx, inputs, `extends:${name}@${directory}`, resolved, seen)
      if (failed !== null) return failed
    } else {
      const failed = recordBabelItem(ctx, inputs, kind, name, directory, seen)
      if (failed !== null) return failed
    }
  }
  for (const literal of [...new Set(paths)].sort()) {
    const base = resolve(directory, literal)
    // A path a config names is something it may read: the files that exist are inputs, and a
    // script among them is scanned too.
    const found = resolveLocalFile(ctx, base)
    if (found !== null) {
      const inner = scanJsConfig(ctx, found, inputs, seen)
      if (inner !== null) return inner
    } else if (ctx.exists(base)) inputs.value(`directory:${base}`, 'present')
  }
  return null
}

function firstOf(array: object): unknown {
  const elements: unknown = Reflect.get(array, 'elements')
  return Array.isArray(elements) ? elements[0] : undefined
}
