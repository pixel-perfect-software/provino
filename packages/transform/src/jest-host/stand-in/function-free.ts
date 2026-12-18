// Which values a `.each` table provably holds no function in, and which titles can print a
// function's source. A function's source is what the transformer wrote, so a table that may hold
// one makes a title (and a snapshot keyed by it) depend on which compiler ran. Pure over a parsed
// program.
import type { Node, Program } from 'oxc-parser'
import { walk } from 'oxc-walker'
import { isLiteral, reassignedNames, stringLiteral, targetNames } from '../../hoist/ast.ts'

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
   * The initializer of the `const` or `let` a name is declared by, or the function declaration
   * that declares it, when that is its only binding and nothing writes or hands the name on; else
   * `null`.
   */
  initializerOf(name: string): Node | null
  /** Whether the file binds the name in any scope. */
  isBound(name: string): boolean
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
  // Only the parents `escapes` reads: of a wrapper, a spread and a property.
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
      case 'FunctionDeclaration':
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
      if (isWrapper(node) || node.type === 'SpreadElement' || node.type === 'Property') {
        parentOf.set(node, parent)
      }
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
          if ('id' in node && node.id !== null) {
            declare(node.id.name, node.type === 'FunctionDeclaration' ? node : null)
          }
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
    isBound: (name) => known().has(name),
    functionFree,
  }
}

/** The specifiers that print nothing a transformer wrote: `%p`, `%d`, `%i`, `%f`, `%j`, `%#`, `%%`. */
const QUIET_SPECIFIERS: ReadonlySet<string> = new Set(['p', 'd', 'i', 'f', 'j', '#', '%'])

/** Whether a placeholder letter can print a function's source: `%s`, `%o` and `%O`. */
function printsSource(letter: string): boolean {
  return !QUIET_SPECIFIERS.has(letter)
}

// jest-each 30.5.2, build/index.js (the file's own line numbers): `formatTitle` L141-148 starts
// from the title with `%%` set aside and the first `%#` and first `%$` replaced by the row index
// (`interpolateTitleIndexAndNumber`, L152; they take no row value), then reduces over the row's values:
// each value fills the first placeholder `SUPPORTED_PLACEHOLDERS` (L117, `%[#Odfijops]`) still in the
// title, `%p` and `%j` through jest-each's own formatters (L145-146) and the rest through
// `util.format` (L147); a value with no placeholder left changes nothing (L144). The title is read
// again after each fill, and only a string value has its `%` set aside (`normalisePlaceholderValue`,
// L149): any other value that prints a `%` puts a new placeholder into the title for the next value.
// `reduce` skips the holes of a sparse row, so a value after a hole fills an earlier placeholder.
const PLACEHOLDER = /%[#Odfijops]/g

/** The text of a title that is a string or an expression-free template, else `null`. */
function literalTitleText(title: Node | undefined): string | null {
  if (title === undefined) return null
  const node = unwrapExpression(title)
  const text = stringLiteral(node)
  if (text !== null) return text
  if (node.type !== 'TemplateLiteral' || node.expressions.length > 0) return null
  return node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join('')
}

/**
 * The placeholder letters of a `.each` title in the order its row values fill them, or `null` when
 * the title can't be read that way: it isn't a string or an expression-free template, it holds a
 * `%c` (which `util.format` fills with a value and prints nothing) or a second `%#` (which no
 * value index replaces and `util.format` would not read as a placeholder).
 */
export function titlePlaceholders(title: Node | undefined): readonly string[] | null {
  const text = literalTitleText(title)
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
  const text = literalTitleText(title)
  if (text === null) return true
  for (let at = text.indexOf('%'); at >= 0; at = text.indexOf('%', at + 1)) {
    const next = text[at + 1]
    if (next === undefined) break
    if (printsSource(next)) return true
    at++
  }
  return false
}

function isFunctionNode(node: Node): boolean {
  return (
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression'
  )
}

/**
 * Whether a value could put a placeholder into a title when it fills one. Only a string has its
 * `%` set aside; any other value is printed as it is, so an object, array, template or regex that
 * holds a `%` in a string, key, template quasi or regex source can. A primitive literal, a
 * function the file names and a name that holds one of those cannot; a value that can't be read
 * can. `nested` is whether the value is printed inside another.
 */
function canInject(
  node: Node,
  index: TableIndex,
  nested: boolean,
  resolving: Set<string>,
): boolean {
  const value = unwrapExpression(node)
  switch (value.type) {
    case 'Literal':
      if ('regex' in value && value.regex) return value.regex.pattern.includes('%')
      return nested && typeof value.value === 'string' && value.value.includes('%')
    case 'TemplateLiteral':
      return (
        value.quasis.some(
          (quasi) => quasi.value.raw.includes('%') || (quasi.value.cooked ?? '').includes('%'),
        ) || value.expressions.some((expression) => canInject(expression, index, true, resolving))
      )
    case 'UnaryExpression': {
      if (value.operator !== '-' && value.operator !== '+') return true
      const operand = unwrapExpression(value.argument)
      if (operand.type === 'Literal') {
        return typeof operand.value !== 'number' && typeof operand.value !== 'bigint'
      }
      return !(
        operand.type === 'Identifier' &&
        NUMBER_LIKE.has(operand.name) &&
        !index.isBound(operand.name)
      )
    }
    case 'Identifier': {
      if (!index.isBound(value.name)) return !UNDEFINED_LIKE.has(value.name)
      const init = index.initializerOf(value.name)
      if (init === null) return true
      if (isFunctionNode(unwrapExpression(init))) return false
      if (resolving.has(value.name)) return true
      resolving.add(value.name)
      try {
        return canInject(init, index, nested, resolving)
      } finally {
        resolving.delete(value.name)
      }
    }
    case 'ArrayExpression':
      return value.elements.some(
        (element) =>
          element !== null &&
          canInject(
            element.type === 'SpreadElement' ? element.argument : element,
            index,
            true,
            resolving,
          ),
      )
    case 'ObjectExpression':
      return value.properties.some((property) => {
        if (property.type === 'SpreadElement') {
          return canInject(property.argument, index, true, resolving)
        }
        if (property.kind !== 'init' || property.method) return true
        const key = property.key
        if (key.type === 'Literal') {
          if (typeof key.value === 'string' && key.value.includes('%')) return true
        } else if (property.computed || key.type !== 'Identifier') return true
        return canInject(property.value, index, true, resolving)
      })
    case 'ArrowFunctionExpression':
    case 'FunctionExpression':
      return false
    default:
      return true
  }
}

/** A row value and the placeholder letter it fills. */
interface Fill {
  readonly value: Node
  readonly letter: string
}

/**
 * Which row value fills which placeholder, when the title and the table are both written out:
 * the title is literal, the table is one array literal (or a name whose only binding is one) of
 * rows with no spread and no hole, and the rows are all arrays or all single values. `null`
 * otherwise.
 */
function placeholderFills(
  title: Node | undefined,
  tables: readonly Node[],
  index: TableIndex,
): readonly Fill[] | null {
  const [table] = tables
  if (table === undefined || tables.length !== 1) return null
  const placeholders = titlePlaceholders(title)
  if (placeholders === null) return null
  let literal = unwrapExpression(table)
  if (literal.type === 'Identifier') {
    const init = index.initializerOf(literal.name)
    if (init === null) return null
    literal = unwrapExpression(init)
  }
  if (literal.type !== 'ArrayExpression') return null
  const rows: Node[] = []
  for (const element of literal.elements) {
    if (element === null || element.type === 'SpreadElement') return null
    const row = unwrapExpression(element)
    if (
      row.type === 'ArrayExpression' &&
      row.elements.some((value) => value === null || value.type === 'SpreadElement')
    ) {
      return null
    }
    rows.push(row)
  }
  // jest-each, build/index.js L138-140: a table whose rows are all arrays is used as it is, else
  // each row is one value (`normaliseTable`, `colToRow`). A row that is certainly no array is a
  // literal, a template, an object or a unary expression.
  const asTable = rows.every((row) => row.type === 'ArrayExpression')
  if (!asTable && !rows.every(isSingleValue)) return null
  const fills: Fill[] = []
  for (const row of rows) {
    const values: readonly (Node | null)[] = row.type === 'ArrayExpression' ? row.elements : [row]
    for (const [column, value] of values.entries()) {
      const letter = placeholders[column]
      if (value !== null && letter !== undefined) fills.push({ value, letter })
    }
  }
  return fills
}

function isSingleValue(row: Node): boolean {
  return isLiteral(row) || row.type === 'ObjectExpression' || row.type === 'UnaryExpression'
}

/**
 * The values a literal title prints: the nodes that fill a `%s`, `%o` or `%O`, when the title
 * and the table are written out and no filled value can inject a placeholder. `null` when the table
 * can't be mapped to the title, or a value that fills a placeholder can inject one: the whole table
 * is judged then.
 */
export function printedValues(
  title: Node | undefined,
  tables: readonly Node[],
  index: TableIndex,
): readonly Node[] | null {
  const fills = placeholderFills(title, tables, index)
  if (fills === null) return null
  if (fills.some(({ value }) => canInject(value, index, false, new Set()))) return null
  return fills.filter(({ letter }) => printsSource(letter)).map(({ value }) => value)
}

/**
 * Whether a title and table that are both written out hold a value that fills a placeholder and
 * can put a new one into the title, so a title that prints nothing of its own may print after all.
 */
export function canInjectPlaceholder(
  title: Node | undefined,
  tables: readonly Node[],
  index: TableIndex,
): boolean {
  const fills = placeholderFills(title, tables, index)
  return fills?.some(({ value }) => canInject(value, index, false, new Set())) ?? false
}
