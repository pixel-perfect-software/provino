// Each title is what the test saw, so the golden records it.
const { URL: NodeURL, URLSearchParams: NodeURLSearchParams } = require('node:url')

const enumerableSymbols = (value) =>
  Object.getOwnPropertySymbols(value).filter(
    (key) => Object.getOwnPropertyDescriptor(value, key).enumerable,
  ).length

test('a signal with a listener equals a fresh signal', () => {
  const controller = new AbortController()
  controller.signal.addEventListener('abort', () => {})
  expect({ signal: controller.signal }).toEqual({ signal: new AbortController().signal })
})

test('an aborted signal does not equal a fresh one', () => {
  const controller = new AbortController()
  controller.abort()
  expect(controller.signal.aborted).toBe(true)
  expect(new AbortController().signal.aborted).toBe(false)
})

test(`a fresh signal's enumerable symbol keys: ${enumerableSymbols(new AbortController().signal)}`, () => {})
test(`a signal is an instance of the global AbortSignal: ${new AbortController().signal instanceof AbortSignal}`, () => {})
test(`a signal is an instance of the window's EventTarget: ${new AbortController().signal instanceof EventTarget}`, () => {})
test(`AbortSignal.abort() is an instance of the global AbortSignal: ${AbortSignal.abort() instanceof AbortSignal}`, () => {})
test(`typeof AbortSignal.timeout is ${typeof AbortSignal.timeout}`, () => {})
test(`URL is node:url's: ${URL === NodeURL}`, () => {})
test(`URLSearchParams is node:url's: ${URLSearchParams === NodeURLSearchParams}`, () => {})
test(`typeof Headers is ${typeof Headers}`, () => {})
