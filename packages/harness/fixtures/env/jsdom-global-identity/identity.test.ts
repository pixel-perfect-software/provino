// Each title is what the test saw, so the golden records it; an error is recorded by its class.
const probe = (read) => {
  try {
    return String(read())
  } catch (error) {
    return `throws ${error?.constructor?.name}`
  }
}
const own = (key) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
  return descriptor === undefined
    ? 'none'
    : `${'value' in descriptor ? 'data' : 'accessor'}${descriptor.enumerable ? ' enumerable' : ''}${descriptor.configurable ? ' configurable' : ''}${descriptor.writable ? ' writable' : ''}`
}

test(`globalThis.constructor.name: ${probe(() => globalThis.constructor.name)}`, () => {})
test(`Object.prototype.toString of the global: ${probe(() => Object.prototype.toString.call(globalThis))}`, () => {})
test(`the global's Symbol.toStringTag: ${probe(() => globalThis[Symbol.toStringTag])}`, () => {})
test(`the global's constructor is the window's: ${probe(() => globalThis.constructor === window.constructor)}`, () => {})
test(`the global's constructor is Window: ${probe(() => globalThis.constructor === Window)}`, () => {})
// What a failing matcher prints for the window: pretty-format names it by its constructor.
const printed = () => {
  try {
    expect(window).toBe(null)
  } catch (error) {
    return error.message
      .split('\n')
      .find((line) => line.startsWith('Received'))
      .trim()
  }
}
test(`pretty-format of the window in a failed toBe: ${probe(printed)}`, () => {})
test(`the global is an instance of Window: ${probe(() => globalThis instanceof Window)}`, () => {})
test(`the global is an instance of EventTarget: ${probe(() => globalThis instanceof EventTarget)}`, () => {})
test(`own constructor on the global: ${probe(() => own('constructor'))}`, () => {})
test(`own Symbol.toStringTag on the global: ${probe(() => own(Symbol.toStringTag))}`, () => {})
test(`the global's constructor key is not enumerable: ${probe(() => !Object.keys(globalThis).includes('constructor'))}`, () => {})
test(`a prototype property still reads through the global: ${probe(() => typeof globalThis.addEventListener)}`, () => {})
test(`an assignment to the global's constructor is kept: ${probe(() => {
  const was = globalThis.constructor
  globalThis.constructor = 1
  const kept = globalThis.constructor
  globalThis.constructor = was
  return kept
})}`, () => {})
