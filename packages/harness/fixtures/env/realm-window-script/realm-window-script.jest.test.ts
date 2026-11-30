/** Runs `source` as a `<script>` in the window and returns what it put in `data-answer`. */
function inWindow(source: string): string | undefined {
  const script = document.createElement('script')
  script.textContent = `document.body.dataset.answer = String(${source})`
  document.body.append(script)
  script.remove()
  return document.body.dataset.answer
}

test('a script sees a div as an instance of its Object', () => {
  expect(inWindow("document.createElement('div') instanceof Object")).toBe('true')
})
test('a script sees a DOMException as an instance of its Error', () => {
  expect(inWindow("new DOMException('x') instanceof Error")).toBe('true')
})
test('a script sees an array literal as an instance of its Array', () => {
  expect(inWindow('[] instanceof Array')).toBe('true')
})
test('a div made in a script is an instance of the test Object', () => {
  inWindow("(document.body.append(document.createElement('section')), true)")
  expect(document.querySelector('section') instanceof Object).toBe(true)
})
test('a script sees the window as an instance of its Object', () => {
  expect(inWindow('window instanceof Object')).toBe('true')
})
test('a script patching its Object.prototype is seen on the window and on nodes', () => {
  expect(
    inWindow(
      "(() => { Object.prototype.scriptPatch = 'x'; const seen = [window.scriptPatch, document.createElement('div').scriptPatch].join(); delete Object.prototype.scriptPatch; return seen })()",
    ),
  ).toBe('x,x')
})
test("a script's own Object.prototype methods are the window's", () => {
  expect(
    inWindow(
      "['hasOwnProperty', 'toString', 'isPrototypeOf'].every((name) => window[name] === Object.prototype[name])",
    ),
  ).toBe('true')
})
test('an iterator of a jsdom collection is an instance of the test Object', () => {
  document.body.append(document.createElement('p'))
  expect(document.querySelectorAll('p').entries() instanceof Object).toBe(true)
})
