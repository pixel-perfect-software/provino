// A JavaScript-evaluated config (`babel.config.js`, `.babelrc.js`, a ts-jest AST transformer) is
// never run to key a file. Its inputs are read from its text instead: the file itself, the local
// files it requires or imports (transitively), the relative paths its string literals name that
// exist, and the environment variables it reads by name (`process.env.X`, `process.env['X']`). Any
// other use of the environment (`process.env[name]`, `{ ...process.env }`, `const { X } = process.env`)
// or a `require`/`import()` of a computed specifier is something a scan can't follow: it declines.
import { dirname, join, resolve } from 'node:path'
import { parseSync } from 'oxc-parser'
import { walk } from 'oxc-walker'
import { type Declined, declined, type InputList, type KeyContext } from './context.ts'

const SCRIPT_EXTENSIONS = ['.js', '.cjs', '.mjs', '.ts', '.cts', '.mts', '.jsx', '.tsx']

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

function isScript(path: string): boolean {
  return SCRIPT_EXTENSIONS.some((extension) => path.endsWith(extension))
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
  if (!isScript(entry)) return null
  const parsed = parseSync(entry, text, { sourceType: 'unambiguous' })
  if (parsed.errors.length > 0) return declined(`${entry} does not parse`)
  const directory = dirname(entry)
  const follow: string[] = []
  const paths: string[] = []
  let failure: Declined | null = null
  const fail = (reason: string): void => {
    failure ??= declined(reason)
  }
  walk(parsed.program, {
    enter(node, parent) {
      switch (node.type) {
        case 'MemberExpression': {
          const { object, property } = node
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
          if (callee.type !== 'Identifier' || callee.name !== 'require') return
          const [argument] = node.arguments
          if (argument?.type === 'Literal' && typeof argument.value === 'string') {
            follow.push(argument.value)
          } else fail(`${entry} requires a computed specifier`)
          return
        }
        case 'ImportExpression': {
          if (node.source.type === 'Literal' && typeof node.source.value === 'string') {
            follow.push(node.source.value)
          } else fail(`${entry} imports a computed specifier`)
          return
        }
        case 'ImportDeclaration':
        case 'ExportAllDeclaration': {
          follow.push(node.source.value)
          return
        }
        case 'ExportNamedDeclaration': {
          if (node.source !== null) follow.push(node.source.value)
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
  const local = new Set<string>()
  for (const specifier of follow) {
    if (!specifier.startsWith('.')) continue
    const found = resolveLocalFile(ctx, resolve(directory, specifier))
    if (found === null) return declined(`${entry} requires ${specifier}, which cannot be found`)
    local.add(found)
  }
  for (const found of [...local].sort()) {
    const inner = scanJsConfig(ctx, found, inputs, seen)
    if (inner !== null) return inner
  }
  for (const literal of paths) {
    const path = resolve(directory, literal)
    if (local.has(path) || seen.has(path)) continue
    // A path a config names is something it may read: the files that exist are inputs.
    if (ctx.readText(path) !== null) inputs.file(path)
    else if (ctx.exists(path)) inputs.value(`directory:${path}`, 'present')
  }
  return null
}
