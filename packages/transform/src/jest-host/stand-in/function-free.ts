// Which values a `.each` table provably holds no function in, and which titles can print a
// function's source. A function's source is what the transformer wrote, so a table that may hold
// one makes a title (and a snapshot keyed by it) depend on which compiler ran. Pure over a parsed
// program.
import type { Node, Program } from 'oxc-parser'
import { walk } from 'oxc-walker'
import { reassignedNames, stringLiteral, targetNames } from '../../hoist/ast.ts'

const UNDEFINED_LIKE: ReadonlySet<string> = new Set(['undefined', 'NaN', 'Infinity'])
const NUMBER_LIKE: ReadonlySet<string> = new Set(['NaN', 'Infinity'])

/** Syntax with no runtime reference in it, which the walk skips. */
const TYPE_ONLY: ReadonlySet<string> = new Set([
  'TSTypeAnnotation',
  'TSTypeParameterDeclaration',
  'TSTypeParameterInstantiation',
  'TSInterfaceDeclaration',
  'TSTypeAliasDeclaration',
])

function isWrapper(node: Node): boolean {
  return (
    node.type === 'TSAsExpression' ||
    node.type === 'TSSatisfiesExpression' ||
    node.type === 'TSNonNullExpression' ||
    node.type === 'TSTypeAssertion' ||
    node.type === 'ParenthesizedExpression'
  )
}

/** The node without a TypeScript wrapper (`as`, `satisfies`, `!`, a parenthesis) around it. */
export function unwrapExpression(node: Node): Node {
  let current = node
  while (
    current.type === 'TSAsExpression' ||
    current.type === 'TSSatisfiesExpression' ||
    current.type === 'TSNonNullExpression' ||
    current.type === 'TSTypeAssertion' ||
    current.type === 'ParenthesizedExpression'
  ) {
    current = current.expression
  }
  return current
}

/** What the file's names are, and which values a table can be shown to hold no function in. */
export interface TableIndex {
  /**
   * The initializer of the `const` or `let` a name is declared by, when that is its only binding
   * and nothing writes or hands the name on; else `null`.
   */
  initializerOf(name: string): Node | null
  /**
   * Whether a value is provably neither a function nor a class: a primitive or regex literal, a
   * signed number, `undefined`, `NaN` or `Infinity` the file doesn't bind, a template of such
   * values, an array or plain object of such values, or a name whose only binding is a `const` or
   * `let` holding one. A call, a member read, `new`, a parameter, an import, a declaration and an
   * unbound global are not provable.
   */
  functionFree(node: Node): boolean
}

/** The state `indexTables` builds on first use: every name's single initializer, or `null`. */
function bindingsOf(program: Program, tables: ReadonlySet<Node>): Map<string, Node | null> {
  const bindings = new Map<string, Node | null>()
  const parentOf = new Map<Node, Node | null>()
  const escaped = new Set<string>()
  const declare = (name: string, init: Node | null): void => {
    bindings.set(name, bindings.has(name) ? null : init)
  }
  const declareAll = (pattern: Node | null): void => {
    for (const name of targetNames(pattern)) declare(name, null)
  }
  // Whether this reference to a name lets something other than a read reach it.
  const escapes = (node: Node, parent: Node | null): boolean => {
    if (parent === null) return false
    switch (parent.type) {
      case 'VariableDeclarator':
        if (parent.id === node) return false
        break
      case 'MemberExpression':
        if (!parent.computed && parent.property === node) return false
        break
      case 'Property':
      case 'MethodDefinition':
      case 'PropertyDefinition':
        if (
          parent.key === node &&
          !parent.computed &&
          !('value' in parent && parent.value === node)
        ) {
          return false
        }
        break
      case 'LabeledStatement':
      case 'BreakStatement':
      case 'ContinueStatement':
        return false
      default:
    }
    let outer: Node = node
    let holder: Node | null = parent
    while (holder !== null && isWrapper(holder)) {
      outer = holder
      holder = parentOf.get(holder) ?? null
    }
    if (holder === null) return false
    switch (holder.type) {
      // A table of a `.each` call; any other argument or callee hands the name on.
      case 'CallExpression':
        return !tables.has(outer)
      case 'ArrayExpression':
      case 'TemplateLiteral':
        return false
      case 'SpreadElement': {
        const literal = parentOf.get(holder)
        return literal?.type !== 'ArrayExpression' && literal?.type !== 'ObjectExpression'
      }
      case 'Property':
        return !(
          holder.value === outer &&
          holder.kind === 'init' &&
          !holder.method &&
          parentOf.get(holder)?.type === 'ObjectExpression'
        )
      case 'VariableDeclarator':
        return holder.init !== outer
      default:
        return true
    }
  }
  walk(program, {
    enter(node, parent) {
      if (TYPE_ONLY.has(node.type)) {
        this.skip()
        return
      }
      parentOf.set(node, parent)
      switch (node.type) {
        case 'VariableDeclaration':
          for (const declarator of node.declarations) {
            if (declarator.id.type === 'Identifier') {
              declare(declarator.id.name, node.kind === 'var' ? null : declarator.init)
            } else declareAll(declarator.id)
          }
          break
        case 'FunctionDeclaration':
        case 'FunctionExpression':
        case 'TSDeclareFunction':
        case 'ArrowFunctionExpression':
          if ('id' in node && node.id !== null) declare(node.id.name, null)
          for (const param of node.params) declareAll(param)
          break
        case 'ClassDeclaration':
        case 'ClassExpression':
          if (node.id !== null) declare(node.id.name, null)
          break
        case 'ImportDeclaration':
          for (const specifier of node.specifiers) declare(specifier.local.name, null)
          break
        case 'CatchClause':
          declareAll(node.param)
          break
        case 'TSEnumDeclaration':
        case 'TSImportEqualsDeclaration':
          declare(node.id.name, null)
          break
        case 'TSModuleDeclaration':
          if (node.id.type === 'Identifier') declare(node.id.name, null)
          break
        case 'Identifier':
          if (escapes(node, parent)) escaped.add(node.name)
          break
        default:
      }
      for (const name of reassignedNames(node)) declare(name, null)
    },
  })
  for (const name of escaped) if (bindings.has(name)) bindings.set(name, null)
  return bindings
}

/**
 * The index a `.each` table is resolved through: every name the file binds or writes, in any
 * scope. A name has a single initializer only when it is declared once, by a `const` or `let`, and
 * every reference to it is a read: a `.each` table, an element, spread or property value of a
 * literal, another initializer or a template's expression. `tables` are the nodes the `.each`
 * calls take as tables. Built when first asked.
 */
export function indexTables(program: Program, tables: ReadonlySet<Node>): TableIndex {
  let bindings: Map<string, Node | null> | null = null
  const known = (): Map<string, Node | null> => (bindings ??= bindingsOf(program, tables))
  const done = new Map<string, boolean>()
  const resolving = new Set<string>()

  const named = (name: string): boolean => {
    const all = known()
    if (!all.has(name)) return UNDEFINED_LIKE.has(name)
    const memo = done.get(name)
    if (memo !== undefined) return memo
    const init = all.get(name) ?? null
    // A name met again while it resolves is a cycle, which is unprovable.
    if (init === null || resolving.has(name)) return false
    resolving.add(name)
    try {
      const result = functionFree(init)
      done.set(name, result)
      return result
    } finally {
      resolving.delete(name)
    }
  }

  const functionFree = (node: Node): boolean => {
    const value = unwrapExpression(node)
    switch (value.type) {
      case 'Literal':
        return true
      case 'TemplateLiteral':
        return value.expressions.every(functionFree)
      case 'UnaryExpression': {
        if (value.operator !== '-' && value.operator !== '+') return false
        const operand = unwrapExpression(value.argument)
        if (operand.type === 'Literal') {
          return typeof operand.value === 'number' || typeof operand.value === 'bigint'
        }
        return (
          operand.type === 'Identifier' &&
          NUMBER_LIKE.has(operand.name) &&
          !known().has(operand.name)
        )
      }
      case 'Identifier':
        return named(value.name)
      case 'ArrayExpression':
        return value.elements.every(
          (element) =>
            element === null ||
            functionFree(element.type === 'SpreadElement' ? element.argument : element),
        )
      case 'ObjectExpression':
        return value.properties.every((property) =>
          property.type === 'SpreadElement'
            ? functionFree(property.argument)
            : property.kind === 'init' &&
              !property.method &&
              (!property.computed || property.key.type === 'Literal') &&
              functionFree(property.value),
        )
      default:
        return false
    }
  }

  return {
    initializerOf: (name) => known().get(name) ?? null,
    functionFree,
  }
}

/** The specifiers that print nothing a transformer wrote: `%p`, `%d`, `%i`, `%f`, `%j`, `%#`, `%%`. */
const QUIET_SPECIFIERS: ReadonlySet<string> = new Set(['p', 'd', 'i', 'f', 'j', '#', '%'])

// jest-each 30.5.2, build/index.js (the file's own line numbers): `formatTitle` L141-148 starts
// from the title with `%%` set aside and the first `%#` and first `%$` replaced by the row index
// (`interpolateTitleIndexAndNumber`, L152; they take no row value), then reduces over the row's values:
// each value fills the first placeholder `SUPPORTED_PLACEHOLDERS` (L117, `%[#Odfijops]`) still in the
// title, `%p` and `%j` through jest-each's own formatters (L145-146) and the rest through
// `util.format` (L147); a value with no placeholder left changes nothing (L144). A table whose rows
// are all arrays is used as it is, else each row is wrapped as a one-value row (`normaliseTable`,
// L137-139).
const PLACEHOLDER = /%[#Odfijops]/g

/**
 * The placeholder letters of a `.each` title in the order its row values fill them, or `null` when
 * the title can't be read that way: it isn't a string or an expression-free template, it holds a
 * `%c` (which `util.format` fills with a value and prints nothing) or a second `%#` (which no
 * value index replaces and `util.format` would not read as a placeholder).
 */
export function titlePlaceholders(title: Node | undefined): readonly string[] | null {
  if (title === undefined) return null
  const node = unwrapExpression(title)
  let text = stringLiteral(node)
  if (text === null && node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    text = node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join('')
  }
  if (text === null) return null
  const rest = text.replaceAll('%%', '').replace('%#', '').replace('%$', '')
  if (rest.includes('%c') || rest.includes('%#')) return null
  return (rest.match(PLACEHOLDER) ?? []).map((placeholder) => placeholder.slice(1))
}

/**
 * Whether a `.each` title can print a function's source. A format specifier outside the quiet set
 * (`%s`, and `%o` and `%O`, which show properties that differ between an arrow and a function
 * expression) can, and so can a title that isn't a string or an expression-free template, or none
 * that can be found. `%p`, `%d`, `%i`, `%f`, `%j`, `%#`, `%%` and `$name` print `[Function name]`
 * or no source under both compilers.
 */
export function titleCanPrintSource(title: Node | undefined): boolean {
  if (title === undefined) return true
  const node = unwrapExpression(title)
  let text = stringLiteral(node)
  if (text === null && node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    text = node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join('')
  }
  if (text === null) return true
  for (let at = text.indexOf('%'); at >= 0; at = text.indexOf('%', at + 1)) {
    const next = text[at + 1]
    if (next === undefined) break
    if (!QUIET_SPECIFIERS.has(next)) return true
    at++
  }
  return false
}
