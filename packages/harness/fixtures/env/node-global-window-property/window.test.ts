// Each title is what the test saw, so the golden records it; an error is recorded by its class.
const probe = (read) => {
  try {
    return String(read())
  } catch (error) {
    return `throws ${error?.constructor?.name}`
  }
}

const fired = () => {
  let count = 0
  const listener = () => {
    count += 1
  }
  window.addEventListener('ping', listener)
  window.dispatchEvent(new window.Event('ping'))
  window.removeEventListener('ping', listener)
  window.dispatchEvent(new window.Event('ping'))
  return count
}

test(`window is the global: ${probe(() => window === globalThis)}`, () => {})
test(`typeof window.removeEventListener: ${probe(() => typeof window.removeEventListener)}`, () => {})
test(`document.defaultView is the window: ${probe(() => document.defaultView === window)}`, () => {})
test(`document.defaultView is the global: ${probe(() => document.defaultView === globalThis)}`, () => {})
test(`typeof document.defaultView.HTMLIFrameElement: ${probe(() => typeof document.defaultView.HTMLIFrameElement)}`, () => {})
test(`a listener on the window fires once, then not after its removal: ${probe(fired)}`, () => {})
test(`typeof setImmediate: ${probe(() => typeof setImmediate)}`, () => {})
test(`typeof fetch: ${probe(() => typeof fetch)}`, () => {})
test(`typeof HTMLElement: ${probe(() => typeof HTMLElement)}`, () => {})
test(`the global has its own HTMLElement: ${probe(() => Object.hasOwn(globalThis, 'HTMLElement'))}`, () => {})
test(`typeof self: ${probe(() => typeof self)}`, () => {})
test(`the deletion mode on the global: ${probe(() => globalThis[Symbol.for('$$jest-deletion-mode')])}`, () => {})
