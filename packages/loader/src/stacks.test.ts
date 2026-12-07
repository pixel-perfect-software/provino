// Source-mapped stacks: a frame in a module the loader compiled is at its line and column in the
// file as written. The loader runs the transform's output in module-runner form, where every
// import is one line of its own above the module's code and Oxc has reprinted the rest, so an
// unmapped frame below a multi-line import is lines off and a column off; and the wrapper opens on
// the body's first line, so an unmapped frame there is off by the wrapper's length.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { runInThisContext } from 'node:vm'
import { neutralPolicy } from '@provino/policy'
import type { Loader, SerializedLoaderConfig, SourceMapV3 } from '@provino/types'
import { afterAll, expect, test } from 'provino'
import { createProjectLoader } from './project.ts'
import { installSourceMappedStacks } from './stacks.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function writeTree(files: Readonly<Record<string, string>>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-loader-stacks-')))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

const CONFIG: SerializedLoaderConfig = {
  hoist: null,
  moduleScope: [],
  extensions: ['.ts', '.js', '.cjs', '.json'],
  conditions: ['node'],
  tsconfig: false,
  mappers: [],
  typescript: 'oxc',
}

/** The position of the first frame of `stack` in `file`, as `line:column`. */
function frameIn(stack: string | undefined, file: string): string | undefined {
  for (const line of (stack ?? '').split('\n')) {
    const at = line.lastIndexOf(`${file}:`)
    if (at !== -1) return /^:(\d+:\d+)/.exec(line.slice(at + file.length))?.[1]
  }
  return undefined
}

const ENTRY = [
  "import type { Shape } from './shape.ts'",
  'import {',
  '  first,',
  '  second,',
  '  third,',
  "} from './values.ts'",
  "import { other } from './other.ts'",
  '',
  'export function made(): Error {',
  '  const shape: Shape = { first, second, third, other }',
  '  return new Error(String(shape.first))',
  '}',
  '',
  'export function thrown(): never {',
  '    throw   new Error(String(second))',
  '}',
  '',
].join('\n')

const TREE = {
  'shape.ts':
    'export interface Shape { first: number; second: number; third: number; other: string }\n',
  'values.ts': 'export const first = 1\nexport const second = 2\nexport const third = 3\n',
  'other.ts': "export const other: string = 'other'\n",
  'entry.test.ts': ENTRY,
  'line-one.ts': "export const made: Error = new Error('one')\n",
  'line-one.cjs': "module.exports = new Error('one')\n",
}

test('a frame below a multi-line import is at the line and column the file has', async () => {
  const root = writeTree(TREE)
  const file = join(root, 'entry.test.ts')
  const loader = await createProjectLoader(root, CONFIG, neutralPolicy.module)
  const uninstall = installSourceMappedStacks(loader)
  try {
    const entry = await loader
      .createFileRegistry(file, { tier: 'registry' })
      .import<{ made(): Error; thrown(): never }>(file)
    assert.equal(frameIn(entry.made().stack, file), '11:10')
    let thrown: unknown
    try {
      entry.thrown()
    } catch (error) {
      thrown = error
    }
    assert.ok(thrown instanceof Error)
    assert.equal(frameIn(thrown.stack, file), '15:13')
  } finally {
    uninstall()
  }
})

test('a frame on the first line is in the file’s columns, not the wrapper’s', async () => {
  const root = writeTree(TREE)
  const loader = await createProjectLoader(root, CONFIG, neutralPolicy.module)
  const registry = loader.createFileRegistry(join(root, 'entry.test.ts'), { tier: 'registry' })
  // No map: a CommonJS file runs as written, so V8's own column is the answer.
  const plain = registry.require<Error>(join(root, 'line-one.cjs'))
  assert.equal(frameIn(plain.stack, join(root, 'line-one.cjs')), '1:18')
  const uninstall = installSourceMappedStacks(loader)
  try {
    const file = join(root, 'line-one.ts')
    const { made } = await registry.import<{ made: Error }>(file)
    assert.equal(frameIn(made.stack, file), '1:28')
  } finally {
    uninstall()
  }
})

/** A stack made in this file, which Node loads as written: the loader never compiled it. */
function nativeFrame(): string | undefined {
  return new Error('native').stack?.split('\n')[1]
}

test('a file the loader did not compile keeps its frame, and the uninstall puts the formatter back', async () => {
  const before = Error.prepareStackTrace
  const plain = nativeFrame()
  const root = writeTree(TREE)
  const loader = await createProjectLoader(root, CONFIG, neutralPolicy.module)
  const uninstall = installSourceMappedStacks(loader)
  try {
    assert.notEqual(Error.prepareStackTrace, before)
    assert.equal(nativeFrame(), plain)
  } finally {
    uninstall()
  }
  assert.equal(Error.prepareStackTrace, before)
  uninstall()
  assert.equal(Error.prepareStackTrace, before)
  // A formatter installed after it is left alone.
  const again = installSourceMappedStacks(loader)
  const later = (error: Error): string => String(error)
  Error.prepareStackTrace = later
  again()
  assert.equal(Error.prepareStackTrace, later)
  Error.prepareStackTrace = before
})

/**
 * A module that reads a stack with `value` as `Error.prepareStackTrace`, then puts the formatter
 * back, as a UI library's development build does around its component-stack read. Its
 * `new Error` is at 10:12 in the file.
 */
const CLEARED = [
  "import { first } from './values.ts'",
  'import {',
  '  second,',
  "} from './values.ts'",
  '',
  'export function cleared(value: unknown): string | undefined {',
  '  const formatter = Error.prepareStackTrace',
  '  ;(Error as { prepareStackTrace?: unknown }).prepareStackTrace = value',
  '  try {',
  '    return new Error(String(first + second)).stack',
  '  } finally {',
  '    Error.prepareStackTrace = formatter',
  '  }',
  '}',
  '',
].join('\n')

/** `body` with the loader's stacks installed over a tree holding `CLEARED`, then uninstalled. */
async function withCleared(
  body: (cleared: (value: unknown) => string | undefined, file: string) => void,
): Promise<void> {
  const root = writeTree({ ...TREE, 'cleared.ts': CLEARED })
  const file = join(root, 'cleared.ts')
  const loader = await createProjectLoader(root, CONFIG, neutralPolicy.module)
  const uninstall = installSourceMappedStacks(loader)
  try {
    const { cleared } = await loader
      .createFileRegistry(join(root, 'entry.test.ts'), { tier: 'registry' })
      .import<{ cleared(value: unknown): string | undefined }>(file)
    body(cleared, file)
  } finally {
    uninstall()
  }
}

test('a stack read while code has set Error.prepareStackTrace to undefined or null is still mapped', async () => {
  await withCleared((cleared, file) => {
    expect(frameIn(cleared(undefined), file)).toBe('10:12')
    expect(frameIn(cleared(null), file)).toBe('10:12')
    // And once the formatter is back, as before.
    expect(frameIn(cleared(Error.prepareStackTrace), file)).toBe('10:12')
  })
})

test('a formatter of the code’s own gets V8’s structured call sites', async () => {
  await withCleared((cleared) => {
    let seen: unknown
    const own = (_error: Error, sites: readonly NodeJS.CallSite[]): string => {
      seen = sites
      return 'own'
    }
    expect(cleared(own)).toBe('own')
    expect(Array.isArray(seen)).toBe(true)
    const first = (seen as readonly NodeJS.CallSite[])[0]
    expect(typeof first?.getLineNumber()).toBe('number')
    expect(typeof first?.getFileName()).toBe('string')
  })
})

test('a function written to Error.prepareStackTrace reads back; a cleared one reads as the mapping formatter', async () => {
  await withCleared(() => {
    const installed = Error.prepareStackTrace
    const own = (error: Error): string => String(error)
    try {
      Error.prepareStackTrace = own
      expect(Error.prepareStackTrace).toBe(own)
      ;(Error as { prepareStackTrace?: unknown }).prepareStackTrace = undefined
      // Not undefined: one realm has one property, and V8 formats with what it reads (a known
      // difference from Jest, whose test context reads back the undefined it was given).
      expect(Error.prepareStackTrace).toBe(installed)
    } finally {
      Error.prepareStackTrace = installed
    }
  })
})

test('the uninstall leaves what code wrote since, and a subclass keeps its own formatter', async () => {
  const before = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')
  const root = writeTree(TREE)
  const loader = await createProjectLoader(root, CONFIG, neutralPolicy.module)
  const uninstall = installSourceMappedStacks(loader)
  const installed = Error.prepareStackTrace
  class Own extends Error {}
  const own = (): string => 'own'
  ;(Own as { prepareStackTrace?: unknown }).prepareStackTrace = own
  expect(Error.prepareStackTrace).toBe(installed)
  expect((Own as { prepareStackTrace?: unknown }).prepareStackTrace).toBe(own)
  ;(Error as { prepareStackTrace?: unknown }).prepareStackTrace = undefined
  uninstall()
  try {
    expect(Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')).toEqual({
      value: undefined,
      writable: true,
      enumerable: false,
      configurable: true,
    })
  } finally {
    if (before === undefined) Reflect.deleteProperty(Error, 'prepareStackTrace')
    else Object.defineProperty(Error, 'prepareStackTrace', before)
  }
})

/** One source-map segment, VLQ-encoded (the fields are deltas, here from zero). */
function segment(...fields: readonly number[]): string {
  const digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let text = ''
  for (const field of fields) {
    let value = field < 0 ? (-field << 1) | 1 : field << 1
    do {
      let digit = value & 31
      value >>>= 5
      if (value > 0) digit |= 32
      text += digits[digit]
    } while (value > 0)
  }
  return text
}

/**
 * A module whose own inline map puts its `new Error` (line 2, column 10) at `orig.ts:6:9`, as a
 * build step's output names the file it came from.
 */
function selfMapped(): string {
  const map = { version: 3, sources: ['orig.ts'], names: [], mappings: `;${segment(9, 0, 5, 8)}` }
  const inline = Buffer.from(JSON.stringify(map)).toString('base64')
  return [
    'export function boom() {',
    "  return new Error('mapped')",
    '}',
    `//# sourceMappingURL=data:application/json;base64,${inline}`,
    '',
  ].join('\n')
}

/** Runs `body` with Node's source maps on, then puts the setting back. */
async function withNodeSourceMaps(body: () => Promise<void>): Promise<void> {
  const was = process.sourceMapsEnabled
  process.setSourceMapsEnabled(true)
  try {
    await body()
  } finally {
    process.setSourceMapsEnabled(was)
  }
}

test('with Node’s source maps on, a compiled file’s own map moves its frame on, as Node’s would', async () => {
  const root = writeTree({ ...TREE, 'boom.js': selfMapped() })
  const file = join(root, 'boom.js')
  const loader = await createProjectLoader(root, CONFIG, neutralPolicy.module)
  const uninstall = installSourceMappedStacks(loader)
  try {
    const { boom } = await loader
      .createFileRegistry(join(root, 'entry.test.ts'), { tier: 'registry' })
      .import<{ boom(): Error }>(file)
    // Off: the file's own map is not read, and the frame is where the file has it.
    assert.equal(frameIn(boom().stack, file), '2:10')
    await withNodeSourceMaps(async () => {
      assert.equal(frameIn(boom().stack, join(root, 'orig.ts')), '6:9')
      assert.equal(frameIn(boom().stack, file), undefined)
    })
  } finally {
    uninstall()
  }
})

// A guard, not a regression: Node's own formatter, which the installed one hands the frames to,
// maps a file Node loaded, and the loader's step must not get in its way.
test('with Node’s source maps on, a file Node loaded is still mapped by Node', async () => {
  const root = writeTree({ ...TREE, 'native.mjs': selfMapped() })
  const loader = await createProjectLoader(root, CONFIG, neutralPolicy.module)
  const uninstall = installSourceMappedStacks(loader)
  try {
    await withNodeSourceMaps(async () => {
      // Node records a module's map as it loads it, so the import is inside the window.
      const { boom }: { boom(): Error } = await import(pathToFileURL(join(root, 'native.mjs')).href)
      assert.equal(frameIn(boom().stack, join(root, 'orig.ts')), '6:9')
    })
  } finally {
    uninstall()
  }
})

/** A frame made in `file`, compiled by `vm` as the loader compiles, at `line` (1-based) of `code`. */
function errorFrom(file: string, code: string): Error {
  return (runInThisContext(code, { filename: file }) as () => Error)()
}

/** A loader that holds `map` for `file` and nothing else. */
function holding(file: string, map: SourceMapV3): Pick<Loader, 'getSourceMap'> {
  return { getSourceMap: (id) => (id === file ? map : null) }
}

/** The file's own map: one segment, at its line 1, column 1, into `orig.ts` line 1. */
const OWN_MAP_LINE_ONE = `//# sourceMappingURL=data:application/json;base64,${Buffer.from(
  JSON.stringify({ version: 3, sources: ['orig.ts'], names: [], mappings: segment(0, 0, 0, 0) }),
).toString('base64')}`

test('with Node’s source maps on, a frame the loader’s map can’t place stays where V8 put it', async () => {
  const root = writeTree({})
  const file = join(root, 'compiled.js')
  // The error is made on line 3, which the record's map has no segment for (a line the loader
  // wrote); the file's own map would place line 1 only, and its nearest earlier entry is wrong.
  const code = [
    '(function () {',
    '  return () =>',
    '    new Error("x")',
    '})()',
    OWN_MAP_LINE_ONE,
  ].join('\n')
  writeFileSync(file, code)
  const record: SourceMapV3 = {
    version: 3,
    sources: [file],
    names: [],
    mappings: segment(0, 0, 0, 0),
  }
  const uninstall = installSourceMappedStacks(holding(file, record))
  try {
    await withNodeSourceMaps(async () => {
      const error = errorFrom(file, code)
      assert.equal(frameIn(error.stack, file), '3:5')
      assert.equal(frameIn(error.stack, join(root, 'orig.ts')), undefined)
    })
  } finally {
    uninstall()
  }
})

test('with Node’s source maps on, a record already mapped past the file is not moved again', async () => {
  const root = writeTree({})
  const file = join(root, 'compiled.js')
  const code = ['(function () {', '  return () => new Error("x")', '})()', OWN_MAP_LINE_ONE].join(
    '\n',
  )
  writeFileSync(file, code)
  // A hosted transformer's map, composed with the file's own: it ends at orig.ts, line 6, column 9.
  const record: SourceMapV3 = {
    version: 3,
    sources: ['orig.ts'],
    names: [],
    mappings: `;${segment(15, 0, 5, 8)}`,
  }
  const uninstall = installSourceMappedStacks(holding(file, record))
  try {
    await withNodeSourceMaps(async () => {
      const error = errorFrom(file, code)
      assert.equal(frameIn(error.stack, file), '6:9')
      assert.equal(frameIn(error.stack, join(root, 'orig.ts')), undefined)
    })
  } finally {
    uninstall()
  }
})

// The runner's own frames (`runnerFile`, `ModulePolicy.stackRunnerFrames: 'hide'`). This file
// stands in for the runner: Node, not the loader under test, loaded it.
const RUNNER_FILE = import.meta.filename

/** The `at` lines of `stack`. */
function framesOf(stack: string | undefined): string[] {
  return (stack ?? '').split('\n').filter((line) => line.trimStart().startsWith('at '))
}

/** Calls `make` from a frame of this file, the stand-in runner's. */
function viaRunner(make: () => Error): Error {
  return make()
}

/** Calls `make` from a frame of this file resumed by Node's tick queue, as a forked worker's test runs. */
async function viaRunnerAfterTick(make: () => Error): Promise<Error> {
  await new Promise<void>((resolve) => {
    process.nextTick(resolve)
  })
  return make()
}

const CALLS = {
  'calls.ts': [
    'export function made(): Error {',
    "  return new Error('made')",
    '}',
    '',
    'export function through(make: () => Error): Error {',
    '  return make()',
    '}',
    '',
  ].join('\n'),
}

test('runnerFile: the runner’s frames below the first other frame are left out, those above it stay', async () => {
  const root = writeTree(CALLS)
  const file = join(root, 'calls.ts')
  const loader = await createProjectLoader(root, CONFIG, neutralPolicy.module)
  const { made, through } = await loader
    .createFileRegistry(file, { tier: 'registry' })
    .import<{ made(): Error; through(make: () => Error): Error }>(file)
  const asked: string[] = []
  const uninstall = installSourceMappedStacks(loader, {
    runnerFile: (frameFile) => {
      asked.push(frameFile)
      return frameFile === RUNNER_FILE
    },
  })
  try {
    // Below the project's frame: none of the runner's.
    const below = framesOf(viaRunner(() => made()).stack)
    assert.ok(below[0]?.includes(file), below[0])
    assert.ok(!below.some((line) => line.includes(RUNNER_FILE)), below.join('\n'))
    // Above it: the runner's frame that made the error stays, and only that one.
    const above = framesOf(through(() => new Error('above')).stack)
    assert.ok(above[0]?.includes(RUNNER_FILE), above[0])
    assert.ok(above[1]?.includes(file), above[1])
    assert.equal(above.filter((line) => line.includes(RUNNER_FILE)).length, 1, above.join('\n'))
    // Each file is asked once, however many stacks name it.
    assert.equal(asked.filter((asked) => asked === RUNNER_FILE).length, 1)
  } finally {
    uninstall()
  }
  // Uninstalled: every frame is back.
  assert.ok(framesOf(viaRunner(() => made()).stack).some((line) => line.includes(RUNNER_FILE)))
})

test('runnerFile: a module the loader compiled is never the runner’s, and with no runner frame nothing moves', async () => {
  const root = writeTree(CALLS)
  const file = join(root, 'calls.ts')
  const loader = await createProjectLoader(root, CONFIG, neutralPolicy.module)
  const { made } = await loader
    .createFileRegistry(file, { tier: 'registry' })
    .import<{ made(): Error }>(file)
  /** The stack's frames, made from one call site whatever the options. */
  const framesWith = (options: Parameters<typeof installSourceMappedStacks>[1]): string[] => {
    const uninstall = installSourceMappedStacks(loader, options)
    try {
      return framesOf(made().stack)
    } finally {
      uninstall()
    }
  }
  const plain = framesWith({})
  assert.ok(plain.length > 1, plain.join('\n'))
  assert.deepEqual(framesWith({ runnerFile: () => true }), plain.slice(0, 1))
  assert.ok(plain[0]?.includes(file), plain[0])
  // Its caller's line differs; the frames and their count don't.
  const none = framesWith({ runnerFile: () => false })
  assert.equal(none.length, plain.length)
  assert.deepEqual(none.slice(0, 2), plain.slice(0, 2))
})

test('runnerFile: Node’s frame that resumed the runner’s own work goes with the runner’s frames, one that called the project’s code stays', async () => {
  const root = writeTree({
    'calls.ts': [
      CALLS['calls.ts'],
      'export function later(): Promise<Error> {',
      "  return new Promise((resolve) => setImmediate(() => resolve(new Error('later'))))",
      '}',
      '',
    ].join('\n'),
  })
  const file = join(root, 'calls.ts')
  const loader = await createProjectLoader(root, CONFIG, neutralPolicy.module)
  const { made, later } = await loader
    .createFileRegistry(file, { tier: 'registry' })
    .import<{ made(): Error; later(): Promise<Error> }>(file)
  const uninstall = installSourceMappedStacks(loader, {
    runnerFile: (frameFile) => frameFile === RUNNER_FILE,
  })
  try {
    // The runner's function resumes from Node's tick queue (`processTicksAndRejections`) here; a
    // microtask checkpoint with no frame of Node's resumes it as often, depending on what else was
    // queued: the stack below the project's frame is the same either way.
    const resumed = await viaRunnerAfterTick(() => made())
    const frames = framesOf(resumed.stack)
    assert.ok(frames[0]?.includes(file), frames.join('\n'))
    assert.deepEqual(frames.slice(1), [], frames.join('\n'))
    // A frame of Node's that called the project's code itself is the project's caller: it stays.
    const timed = await later()
    assert.ok(
      framesOf(timed.stack).some((line) => line.includes('node:internal/timers')),
      timed.stack,
    )
  } finally {
    uninstall()
  }
})

// The header above the frames (`header`, `ModulePolicy.stackHeader`).
test('header: name-message writes "<name>: <message>"; engine keeps the formatter’s header', async () => {
  const root = writeTree(CALLS)
  const loader = await createProjectLoader(root, CONFIG, neutralPolicy.module)
  const firstLine = (stack: unknown): string => String(stack).split('\n')[0] ?? ''
  const uninstall = installSourceMappedStacks(loader, { header: 'name-message' })
  try {
    expect(firstLine(new Error('').stack)).toBe('Error: ')
    expect(firstLine(new TypeError().stack)).toBe('TypeError: ')
    expect(firstLine(new AggregateError([], '').stack)).toBe('AggregateError: ')
    const renamed = new Error('m')
    renamed.name = ''
    expect(firstLine(renamed.stack)).toBe('Error: m')
    const numbered = new Error('m')
    Reflect.set(numbered, 'message', 42)
    expect(firstLine(numbered.stack)).toBe('Error: 42')
    // Node's coded error loses its `[ERR_X]`, as under Jest.
    let coded: unknown
    try {
      join(1 as unknown as string)
    } catch (error) {
      coded = error
    }
    expect(firstLine((coded as Error).stack)).toMatch(/^TypeError: The "path" argument/)
    const plain: { stack?: unknown } = {}
    Error.captureStackTrace(plain)
    expect(firstLine(plain.stack)).toBe('Error: ')
    // A multi-line message stays whole, and the frames follow it.
    const lines = String(new Error('a\nb').stack).split('\n')
    expect(lines.slice(0, 2)).toEqual(['Error: a', 'b'])
    expect(lines[2]).toMatch(/^ {4}at /)
  } finally {
    uninstall()
  }
  const engine = installSourceMappedStacks(loader)
  try {
    expect(firstLine(new Error('').stack)).toBe('Error')
  } finally {
    engine()
  }
})
