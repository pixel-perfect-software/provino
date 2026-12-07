// The frames with no file on a stack captured inside a test, a hook or a describe body: a stack
// filter that keeps only the project's own frames and frames with no file (Node gives a builtin's
// frame, such as `new Promise (<anonymous>)`, no file) sees exactly these. jest-circus calls each
// test and hook inside a `new Promise` executor, so its frame is below the function.
function show(where: string, error: Error): void {
  const frames: string[] = []
  for (const line of String(error.stack).split('\n').slice(1)) {
    const frame = line.trim().replace(/^at /, '')
    // The synchronous part only: the `async …` frames V8 adds after it are the host's awaits.
    if (frame.startsWith('async ')) break
    const location = /\(([^()]*)\)$/.exec(frame)?.[1] ?? frame
    if (location === '<anonymous>' || location === 'native' || location.startsWith('index ')) {
      frames.push(frame)
    }
  }
  trace(`${where}: ${frames.length === 0 ? '(none)' : frames.join(', ')}`)
}

// Deep enough for every frame below a test, whatever limit the host process set; put back after.
const stackTraceLimit = Error.stackTraceLimit
Error.stackTraceLimit = 100
afterAll(() => {
  Error.stackTraceLimit = stackTraceLimit
})

describe('frames', () => {
  show('describe body', new Error())
  beforeAll(() => show('beforeAll', new Error()))
  beforeEach(() => show('beforeEach', new Error()))
  afterEach(() => show('afterEach', new Error()))
  afterAll(() => show('afterAll', new Error()))

  test('a sync test', () => show('sync test', new Error()))
  test('an async test', async () => {
    show('async test before an await', new Error())
    await Promise.resolve()
    show('async test after an await', new Error())
  })
  test('a test that takes done', (done) => {
    show('done test', new Error())
    done()
  })
  test.each([[1]])('a test.each row %i', (n) => show(`test.each row ${n}`, new Error()))
  test('a generator test', function* () {
    show('generator test', new Error())
    yield Promise.resolve()
    show('generator test after a yield', new Error())
  })
  test.concurrent('a concurrent test', async () => show('concurrent test', new Error()))
})
