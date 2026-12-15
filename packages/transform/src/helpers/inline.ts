// Replaces the imports of Oxc's runtime helpers with in-house declarations. A helper import is one
// line, and the declaration that takes its place is one line, so the line count and every line
// after it stay where they were and the source map needs no recomposition.
import { helperDeclaration, isDecoratorHelper } from './decorators.ts'

const PACKAGE = '@oxc-project/runtime/helpers/'

// `import _x from "@oxc-project/runtime/helpers/x";` (module output) or
// `var _x = require("@oxc-project/runtime/helpers/x");` (CommonJS output): the whole line.
const HELPER_LINE =
  /^(?:import\s+([\w$]+)\s+from\s+|(?:var|let|const)\s+([\w$]+)\s*=\s*require\()\s*["']@oxc-project\/runtime\/helpers\/([\w$]+)(?:\.js)?["']\s*\)?\s*;?[ \t]*$/gm

const ANY_REFERENCE = /@oxc-project\/runtime\/helpers\/([\w$]+)/g

/** The result of `inlineHelpers`. */
export interface InlinedHelpers {
  readonly code: string
  /** Helpers still imported from the package: no in-house version, or not a whole-line import. */
  readonly unknown: readonly string[]
}

/**
 * Swaps each `@oxc-project/runtime/helpers/<name>` import line for a function declaration when
 * `<name>` is a decorator helper. What is left over is named in `unknown`, so the caller can
 * send the file somewhere that can run it.
 */
export function inlineHelpers(code: string): InlinedHelpers {
  if (!code.includes(PACKAGE)) return { code, unknown: [] }
  const out = code.replace(
    HELPER_LINE,
    (line, importName?: string, requireName?: string, name?: string) => {
      const local = importName ?? requireName
      if (local === undefined || name === undefined || !isDecoratorHelper(name)) return line
      return helperDeclaration(name, local)
    },
  )
  const unknown = new Set<string>()
  for (const match of out.matchAll(ANY_REFERENCE)) {
    const name = match[1]
    if (name !== undefined) unknown.add(name)
  }
  return { code: out, unknown: [...unknown] }
}
