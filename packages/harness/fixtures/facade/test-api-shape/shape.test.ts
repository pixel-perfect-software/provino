// The test API's members, walked as a property-testing package walks them, and the error each bad
// argument gives, at collection and inside a running test. Everything seen goes to `report.txt`.
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')

const lines: string[] = []
const DEPTH = 5

/** Each member as `path: typeof`, depth first in `Object.keys` order; a member that is an ancestor is `<cycle>`. */
function walk(path: string, value: unknown, depth: number, ancestors: readonly unknown[]): void {
  if (ancestors.includes(value)) {
    lines.push(`${path}: <cycle>`)
    return
  }
  lines.push(`${path}: ${typeof value}`)
  if (depth === DEPTH) return
  if (typeof value !== 'function' && (typeof value !== 'object' || value === null)) return
  for (const key of Object.keys(value as object)) {
    walk(`${path}.${key}`, (value as Record<string, unknown>)[key], depth + 1, [
      ...ancestors,
      value,
    ])
  }
}

const globals = globalThis as unknown as Record<string, unknown>
for (const name of ['test', 'it', 'describe', 'fit', 'xit', 'xtest', 'fdescribe', 'xdescribe']) {
  walk(name, globals[name], 0, [])
}
lines.push(`it is test: ${globals.it === globals.test}`)

/** What a call throws: the error's name and message, or that it threw nothing. */
function thrown(call: () => unknown): string {
  try {
    call()
    return 'nothing thrown'
  } catch (error) {
    const { name, message } = error as { name?: unknown; message?: unknown }
    return `${String(name)}: ${String(message)}`
  }
}

const anonymous = [() => {}][0]
const g = globals as Record<string, (...args: unknown[]) => unknown> & {
  test: { skip: (...args: unknown[]) => unknown; todo: (...args: unknown[]) => unknown }
  it: { todo: (...args: unknown[]) => unknown }
}

/** Every bad call, by a label. */
const CASES: ReadonlyArray<readonly [string, () => unknown]> = [
  ...['beforeEach', 'beforeAll', 'afterEach', 'afterAll'].flatMap((hook) =>
    (['String', 1, [], {}, Symbol('hello'), true, null, undefined] as const).map(
      (value) =>
        [
          `${hook}(${typeof value === 'symbol' ? 'Symbol' : (JSON.stringify(value) ?? 'undefined')})`,
          () => g[hook](value),
        ] as const,
    ),
  ),
  ["it('test1')", () => g.it('test1')],
  ["test('test4')", () => g.test('test4')],
  ["test.skip('skipped')", () => g.test.skip('skipped')],
  ['it(anonymous function, fn)', () => g.it(anonymous, () => {})],
  ['test(anonymous function)', () => g.test(anonymous)],
  ['test(null, fn)', () => g.test(null, () => {})],
  ['test({}, fn)', () => g.test({}, () => {})],
  ['test(true, fn)', () => g.test(true, () => {})],
  ["it('test3', 'test3b')", () => g.it('test3', 'test3b')],
  ["test('test6', 'test6b')", () => g.test('test6', 'test6b')],
  ["describe('block')", () => g.describe('block')],
  ["describe('block', 'body')", () => g.describe('block', 'body')],
  ['describe(null)', () => g.describe(null)],
  ['describe(anonymous function)', () => g.describe(anonymous)],
  ['describe(anonymous function, fn)', () => g.describe(anonymous, () => {})],
  ['it.todo()', () => g.it.todo()],
  ["it.todo('test1', fn)", () => g.it.todo('test1', () => {})],
  ['it.todo(anonymous function)', () => g.it.todo(anonymous)],
  ['test.todo(1)', () => g.test.todo(1)],
]

for (const [label, call] of CASES) lines.push(`collecting: ${label}: ${thrown(call)}`)

test('argument errors inside a running test', () => {
  for (const [label, call] of CASES) lines.push(`in a test: ${label}: ${thrown(call)}`)
})

afterAll(() => {
  writeFileSync(join(__dirname, 'report.txt'), `${lines.join('\n')}\n`)
})
