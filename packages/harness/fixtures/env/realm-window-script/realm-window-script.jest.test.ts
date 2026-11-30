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
