// The resolution conditions the loader and the graph resolve with: one default in one place, and
// the ones Node's own resolution uses in this process.

/** `conditions` when the caller gave some, else Node's (`['node']`). */
export function conditionsOf(options: {
  readonly conditions?: readonly string[] | undefined
}): readonly string[] {
  return options.conditions ?? ['node']
}

/** What `nativeConditions` reads of the process; a test passes its own. */
export interface NodeProcessFacts {
  /** `process.features.require_module`: whether `require()` loads ES modules (require(esm)). */
  readonly requireModule: boolean
  /** `NODE_OPTIONS` as Node tokenises it, then `process.execArgv`: the command line comes last, so it wins. */
  readonly flags: readonly string[]
}

/**
 * `NODE_OPTIONS` split as Node's `ParseNodeOptionsEnvVar` (`src/node_options.cc`, the same on
 * 22.15, 24 and 26) does: a space (only a space) ends a token outside quotes; a double quote
 * starts or ends a quoted run and is dropped; inside a quoted run a backslash takes the next
 * character literally. Node rejects an unterminated quote or a trailing backslash; this reads
 * what it has.
 */
export function parseNodeOptions(options: string): string[] {
  const tokens: string[] = []
  let inString = false
  let startNew = true
  for (let i = 0; i < options.length; i++) {
    let c = options.charAt(i)
    if (c === '\\' && inString) {
      if (i + 1 === options.length) break
      c = options.charAt(++i)
    } else if (c === ' ' && !inString) {
      startNew = true
      continue
    } else if (c === '"') {
      inString = !inString
      continue
    }
    if (startNew) {
      tokens.push(c)
      startNew = false
    } else {
      tokens[tokens.length - 1] += c
    }
  }
  return tokens
}

function processFacts(): NodeProcessFacts {
  const options = process.env.NODE_OPTIONS
  return {
    requireModule: Reflect.get(process.features, 'require_module') === true,
    flags: [...(options === undefined ? [] : parseNodeOptions(options)), ...process.execArgv],
  }
}

/** The values of `--conditions`/`-C` among `flags` (`--conditions=x`, `--conditions x`, `-C x`). */
function userConditions(flags: readonly string[]): string[] {
  const conditions: string[] = []
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i] ?? ''
    const eq = flag.indexOf('=')
    const name = eq === -1 ? flag : flag.slice(0, eq)
    if (name !== '--conditions' && name !== '-C') continue
    const value = eq === -1 ? flags[++i] : flag.slice(eq + 1)
    if (value !== undefined && value !== '') conditions.push(value)
  }
  return conditions
}

/**
 * The conditions Node's own resolution adds, in this process, to the call kind's (`require` or
 * `import`, which the resolver adds by the edge's kind): `node`; `node-addons` unless
 * `--no-addons`; `module-sync` when `require(esm)` is on (`process.features.require_module`,
 * true by default from Node 22.12); and each `--conditions` flag's. That is Node's
 * `initializeCjsConditions` (`lib/internal/modules/helpers.js`) and its ESM twin
 * `initializeDefaultConditions` (`esm/utils.js`), the same on 22.15, 24 and 26. Node 26 also adds
 * `worker` inside a Web Worker, which a Provino worker (a worker thread or a child process) is not.
 */
export function nativeConditions(facts: NodeProcessFacts = processFacts()): readonly string[] {
  let addons = true
  for (const flag of facts.flags) {
    if (flag === '--no-addons') addons = false
    else if (flag === '--addons') addons = true
  }
  return [
    ...new Set([
      'node',
      ...(addons ? ['node-addons'] : []),
      ...(facts.requireModule ? ['module-sync'] : []),
      ...userConditions(facts.flags),
    ]),
  ]
}
