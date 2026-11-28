// Rolldown-style hook filters (`{ filter: { id, code } }`), as Vite 8's `pluginFilter.ts` reads
// them: for `id` a string is a glob, for `code` a substring; a RegExp is tested as it is. A
// filter keeps a plugin's hook from running at all, which is what makes a plugin like
// vite-tsconfig-paths or vue cheap on the files they ignore.

/** A pattern or a list of them. */
export type FilterPattern = string | RegExp | readonly (string | RegExp)[]

/** `include` and `exclude`, or the include list alone. */
export type FilterValue =
  | FilterPattern
  | { readonly include?: FilterPattern; readonly exclude?: FilterPattern }

/**
 * A hook's `filter`.
 * @public
 */
export interface HookFilter {
  readonly id?: FilterValue
  readonly code?: FilterValue
}

const compiled = new Map<string, RegExp>()

/** The compiled glob, kept: a filter runs for every file a hook sees. */
function globFor(glob: string): RegExp {
  let regExp = compiled.get(glob)
  if (regExp === undefined) {
    regExp = globToRegExp(glob)
    compiled.set(glob, regExp)
  }
  return regExp
}

/** Glob to RegExp: `*`, `?`, `**` (and a `**\/` that may match nothing), `{a,b}` and `[...]` classes. */
function globToRegExp(glob: string): RegExp {
  let source = ''
  let braces = 0
  for (let i = 0; i < glob.length; i++) {
    const char = glob.charAt(i)
    if (char === '*') {
      if (glob.charAt(i + 1) === '*') {
        i++
        if (glob.charAt(i + 1) === '/') {
          i++
          source += '(?:.*/)?'
        } else {
          source += '.*'
        }
      } else {
        source += '[^/]*'
      }
    } else if (char === '?') {
      source += '[^/]'
    } else if (char === '{') {
      braces++
      source += '(?:'
    } else if (char === '}' && braces > 0) {
      braces--
      source += ')'
    } else if (char === ',' && braces > 0) {
      source += '|'
    } else if (char === '[') {
      const end = glob.indexOf(']', i + 2)
      if (end === -1) {
        source += '\\['
      } else {
        const body = glob.slice(i + 1, end)
        source += `[${body.startsWith('!') ? `^${body.slice(1)}` : body}]`
        i = end
      }
    } else {
      source += char.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
    }
  }
  return new RegExp(`^${source}$`)
}

function toList(pattern: FilterPattern): readonly (string | RegExp)[] {
  return typeof pattern === 'string' || pattern instanceof RegExp ? [pattern] : pattern
}

/** A predicate over one id or one module's code. */
export type FilterTest = (text: string) => boolean

/** Backslashes as `/` (Vite's `slash`): ids and globs compare in POSIX form. */
function slash(path: string): string {
  return path.replaceAll('\\', '/')
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)
}

/**
 * A glob as Vite 8's `getMatcherString` makes it: one that is absolute or starts with `**` as it
 * is, any other joined onto the root.
 */
function matcherString(glob: string, root: string): string {
  if (glob.startsWith('**') || isAbsolutePath(glob)) return slash(glob)
  return slash(`${root.replace(/[\\/]+$/, '')}/${glob.replace(/^\.\//, '')}`)
}

/** `include` and `exclude` as Vite's `normalizeFilter` reads them. */
function normalized(value: FilterValue): {
  readonly include: readonly (string | RegExp)[] | undefined
  readonly exclude: readonly (string | RegExp)[] | undefined
} {
  if (typeof value === 'string' || value instanceof RegExp || Array.isArray(value)) {
    return { include: toList(value as FilterPattern), exclude: undefined }
  }
  const { include, exclude } = value as {
    readonly include?: FilterPattern
    readonly exclude?: FilterPattern
  }
  return {
    include: include === undefined ? undefined : toList(include),
    exclude: exclude === undefined ? undefined : toList(exclude),
  }
}

/** Vite's `createFilter`: excluded never passes; with an include list, one entry must match. */
function combine(
  include: readonly FilterTest[] | undefined,
  exclude: readonly FilterTest[] | undefined,
): FilterTest {
  return (text) => {
    if (exclude?.some((test) => test(text)) === true) return false
    if (include?.some((test) => test(text)) === true) return true
    return include === undefined || include.length === 0
  }
}

function testRegExp(pattern: RegExp, text: string): boolean {
  const result = pattern.test(text)
  pattern.lastIndex = 0
  return result
}

/**
 * A hook's `filter.id` as Vite 8's `createIdFilter` reads it: a RegExp is tested on the id with its
 * slashes normalised; a string is a glob (Vite's picomatch with `dot: true`), joined onto `root`
 * unless it is absolute or starts with `**`. `undefined` for no filter.
 */
export function createIdFilter(
  value: FilterValue | undefined,
  root: string,
): FilterTest | undefined {
  if (value === undefined) return undefined
  const one = (pattern: string | RegExp): FilterTest => {
    if (pattern instanceof RegExp) return (id) => testRegExp(pattern, slash(id))
    const glob = globFor(matcherString(pattern, root))
    return (id) => glob.test(slash(id))
  }
  const { include, exclude } = normalized(value)
  return combine(include?.map(one), exclude?.map(one))
}

/**
 * A hook's `filter.code` as Vite 8's `createCodeFilter` reads it: a string matches code that
 * contains it, a RegExp is tested on the code. `undefined` for no filter.
 */
export function createCodeFilter(value: FilterValue | undefined): FilterTest | undefined {
  if (value === undefined) return undefined
  const one = (pattern: string | RegExp): FilterTest =>
    pattern instanceof RegExp
      ? (code) => testRegExp(pattern, code)
      : (code) => code.includes(pattern)
  const { include, exclude } = normalized(value)
  return combine(include?.map(one), exclude?.map(one))
}
