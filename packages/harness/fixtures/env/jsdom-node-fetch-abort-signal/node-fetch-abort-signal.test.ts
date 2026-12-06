// Each title holds what the test saw, so the golden records it. The environment hands the window
// Node's `fetch`, `Request`, `Response` and `Headers`, and leaves the window's own `AbortController`
// and `AbortSignal`. No request is sent: a `Request` is only constructed. Whether a `Request` takes a
// signal the test made is undici's own check, which differs by Node version (22.15's takes the
// window's signal, 24's and 26's throw), so it is not asked here: the first title shows whose
// signal the test makes.
const URL_TEXT = 'http://localhost/'

/** The name of what `run` throws (read off the error, which may be of another realm's class). */
function thrown(run: () => unknown): string {
  try {
    run()
    return 'nothing'
  } catch (error) {
    return String((error as { name?: unknown }).name)
  }
}

test(`a signal the test makes is an instance of the window's EventTarget: ${new AbortController().signal instanceof EventTarget}`, () => {})
test(`a Request's signal is an instance of the test's AbortSignal: ${new Request(URL_TEXT).signal instanceof AbortSignal}`, () => {})
test(`a Request's signal is an instance of the window's EventTarget: ${new Request(URL_TEXT).signal instanceof EventTarget}`, () => {})
test(`a Request made with another Request's signal throws: ${thrown(() => new Request(URL_TEXT, { signal: new Request(URL_TEXT).signal }))}`, () => {})

test("a Request's signal follows the signal it was made with", () => {
  const first = new Request(URL_TEXT)
  const second = new Request(URL_TEXT, { signal: first.signal })
  expect(second.signal.aborted).toBe(false)
  expect(second.signal instanceof AbortSignal).toBe(false)
})

test('a stack formatter that returns the frames changes none of it', () => {
  const previous = Error.prepareStackTrace
  Error.prepareStackTrace = (_error, frames) => frames
  try {
    expect(new AbortController().signal instanceof EventTarget).toBe(true)
    expect(new Request(URL_TEXT).signal instanceof AbortSignal).toBe(false)
    expect(thrown(() => new Request(URL_TEXT, { signal: new Request(URL_TEXT).signal }))).toBe(
      'nothing',
    )
  } finally {
    Error.prepareStackTrace = previous
  }
})
