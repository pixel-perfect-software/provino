// What a happy-dom file's code sees of Node's scheduling globals under Vitest 5.0.5.
const seen = (): string =>
  [typeof setImmediate, typeof clearImmediate, typeof MessageChannel].join(' ')

test(`in the test: ${seen()}`, () => {})

let inListener = ''
document.addEventListener('ping', () => {
  inListener = seen()
})
document.dispatchEvent(new Event('ping'))

test(`in a listener the DOM calls: ${inListener}`, () => {})
