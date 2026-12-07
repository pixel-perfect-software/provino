const { realpathSync, writeFileSync } = require('node:fs') as typeof import('node:fs')
const { dirname, join, parse, relative } = require('node:path') as typeof import('node:path')

const root = join(__dirname, '..')
const fromRoot = (path: string): string => relative(root, path).split('\\').join('/')

test('a bare name is found from a listed directory the requiring file cannot reach', () => {
  expect(() => require.resolve('hidden-pkg')).toThrow("Cannot find module 'hidden-pkg'")
  const resolved = require.resolve('hidden-pkg', { paths: [join(root, 'store/jest')] })
  expect(fromRoot(resolved)).toBe('store/node_modules/hidden-pkg/index.js')
})

test("a relative directory in paths is taken from the requiring file's directory", () => {
  const resolved = require.resolve('hidden-pkg', { paths: ['../store/jest'] })
  expect(fromRoot(resolved)).toBe('store/node_modules/hidden-pkg/index.js')
})

test('a relative name resolves against a listed directory', () => {
  const resolved = require.resolve('./tsconfig.json', { paths: [join(root, 'config')] })
  expect(fromRoot(resolved)).toBe('config/tsconfig.json')
})

test('a later directory is tried when an earlier one misses', () => {
  const resolved = require.resolve('./tsconfig.json', {
    paths: [join(root, 'src'), join(root, 'config')],
  })
  expect(fromRoot(resolved)).toBe('config/tsconfig.json')
})

test('a bare name is looked up in the listed directory itself', () => {
  const resolved = require.resolve('self-pkg', { paths: [join(root, 'vendor')] })
  expect(fromRoot(resolved)).toBe('vendor/self-pkg/index.ts')
})

test('a moduleNameMapper rule answers before the listed directories', () => {
  const resolved = require.resolve('mapped-name', { paths: [join(root, 'store/jest')] })
  expect(fromRoot(resolved)).toBe('src/mapped.ts')
})

test('a name no listed directory has throws, naming the paths', () => {
  let error: (Error & { code?: string }) | undefined
  try {
    require.resolve('nowhere-pkg', { paths: ['../store/jest', 'missing'] })
  } catch (thrown) {
    error = thrown as Error & { code?: string }
  }
  writeFileSync(join(root, 'miss-message.txt'), error?.message ?? '')
  expect(error?.code).toBe('MODULE_NOT_FOUND')
  expect(error?.message).toBe(
    `Cannot resolve module 'nowhere-pkg' from paths ['../store/jest', 'missing'] from ${__filename}`,
  )
})

const resolveWith = (name: string, paths: unknown) => (): string =>
  require.resolve(name, { paths } as unknown as { paths: string[] })

const outcome = (run: () => string): string => {
  try {
    return `resolved ${fromRoot(run())}`
  } catch (thrown) {
    const error = thrown as Error & { code?: string }
    return `${error.name} ${error.code ?? '-'}: ${error.message}`
  }
}

test('an empty list misses, with an empty quoted entry in the message, even for a builtin', () => {
  const listed = "['']"
  expect(outcome(resolveWith('nowhere-pkg', []))).toBe(
    `Error MODULE_NOT_FOUND: Cannot resolve module 'nowhere-pkg' from paths ${listed} from ${__filename}`,
  )
  expect(outcome(resolveWith('fs', []))).toBe(
    `Error MODULE_NOT_FOUND: Cannot resolve module 'fs' from paths ${listed} from ${__filename}`,
  )
})

test('a builtin resolves from a listed directory', () => {
  expect(outcome(resolveWith('fs', ['x']))).toBe('resolved fs')
})

test('a paths that is not an array is iterated, and a miss then cannot join it', () => {
  expect(outcome(resolveWith('nowhere-pkg', 'store'))).toBe(
    'TypeError -: options.paths.join is not a function',
  )
  expect(outcome(resolveWith('fs', 'store'))).toBe('resolved fs')
  expect(outcome(resolveWith('nowhere-pkg', 5))).toBe('TypeError -: options.paths is not iterable')
  expect(outcome(resolveWith('fs', 5))).toBe('TypeError -: options.paths is not iterable')
  expect(outcome(resolveWith('nowhere-pkg', {}))).toBe('TypeError -: options.paths is not iterable')
})

test('a falsy paths is no paths', () => {
  expect(outcome(resolveWith('nowhere-pkg', null))).toContain("Cannot find module 'nowhere-pkg'")
  expect(outcome(resolveWith('hidden-pkg', ['../store/jest']))).toBe(
    'resolved store/node_modules/hidden-pkg/index.js',
  )
})

test('the outcomes are written for the recording', () => {
  const cases: [string, unknown][] = [
    ['nowhere-pkg', []],
    ['fs', []],
    ['fs', ['x']],
    ['nowhere-pkg', 'store'],
    ['fs', 'store'],
    ['nowhere-pkg', 5],
    ['fs', 5],
    ['nowhere-pkg', null],
    ['nowhere-pkg', {}],
  ]
  writeFileSync(
    join(root, 'edge-cases.txt'),
    cases.map(([name, paths]) => outcome(resolveWith(name, paths))).join('\n'),
  )
})

test('a builtin resolves to the name as written', () => {
  expect(require.resolve('fs')).toBe('fs')
  expect(require.resolve('node:fs')).toBe('node:fs')
  expect(require.resolve('fs', { paths: [root] })).toBe('fs')
})

// The lookup list for a name: the fixture's directories named from its root, then whether the
// directories above the root follow (each with every module directory, in order), then what is left:
// nothing, Node's global paths, or how many other entries.
const describePaths = (list: readonly string[] | null): string => {
  if (list === null) return 'null'
  const realRoot = realpathSync(root)
  const inside = list.filter((entry) => entry === realRoot || entry.startsWith(`${realRoot}/`))
  const named = inside.map((entry) => `<root>/${relative(realRoot, entry).split('\\').join('/')}`)
  const above: string[] = []
  for (let dir = dirname(realRoot); ; dir = dirname(dir)) {
    above.push(dir)
    if (dir === parse(dir).root) break
  }
  const moduleDirs = [...new Set(inside.map((entry) => entry.slice(entry.lastIndexOf('/') + 1)))]
  const expectedAbove = above.flatMap((dir) => moduleDirs.map((name) => join(dir, name)))
  const rest = list.slice(inside.length)
  const listedAbove = rest.filter((entry) => expectedAbove.includes(entry))
  const left = rest.filter((entry) => !expectedAbove.includes(entry))
  const globals = (require('node:module') as { globalPaths: string[] }).globalPaths
  const aboveText =
    listedAbove.length === 0
      ? 'none'
      : JSON.stringify(listedAbove) === JSON.stringify(expectedAbove)
        ? 'each ancestor with each module directory'
        : `${listedAbove.length} of ${expectedAbove.length}`
  const leftText =
    left.length === 0
      ? 'nothing'
      : JSON.stringify(left) === JSON.stringify(globals)
        ? "Node's global paths"
        : `${left.length} other entries`
  return `[${named.join(', ')}]; above the root: ${aboveText}; then: ${leftText}`
}

const pathsOutcome = (name: unknown): string => {
  try {
    return describePaths(require.resolve.paths(name as string))
  } catch (thrown) {
    const error = thrown as Error & { code?: string }
    return `${error.name} ${error.code ?? '-'}: ${error.message}`
  }
}

test('require.resolve.paths answers from the requiring file and the module directories', () => {
  const cases: unknown[] = [
    'fs',
    'node:fs',
    './x',
    '../x',
    '.hidden',
    'hidden-pkg',
    '@scope/pkg',
    '',
    null,
  ]
  const lines = cases.map((name) => `${JSON.stringify(name)}: ${pathsOutcome(name)}`)
  writeFileSync(join(root, 'paths-lists.txt'), lines.join('\n'))
  expect(pathsOutcome('fs')).toBe('null')
  expect(pathsOutcome('./x')).toBe('[<root>/tests]; above the root: none; then: nothing')
})
