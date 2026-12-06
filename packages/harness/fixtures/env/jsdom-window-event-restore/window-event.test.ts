// React's development build undoes its write to window.event this way: it saves the descriptor,
// assigns, and defines the saved descriptor again.
test('an assignment then the saved descriptor put back reads no event', () => {
  const saved = Object.getOwnPropertyDescriptor(window, 'event')
  window.event = 'stale'
  expect(window.event).toBe('stale')
  Object.defineProperty(window, 'event', saved)
  expect(window.event).toBeUndefined()
})

test('a later test reads no event outside a dispatch', () => {
  expect(window.event).toBeUndefined()
})

test('a listener reads the event being dispatched, and none after it', () => {
  const target = document.createElement('button')
  let seen: unknown
  target.addEventListener('click', () => {
    seen = window.event
  })
  const event = new MouseEvent('click')
  target.dispatchEvent(event)
  expect(seen).toBe(event)
  expect(window.event).toBeUndefined()
})

test('an assignment left in place is a plain data property holding the value', () => {
  window.event = 'kept'
  expect(window.event).toBe('kept')
  expect(Object.getOwnPropertyDescriptor(window, 'event')).toEqual({
    value: 'kept',
    writable: true,
    enumerable: true,
    configurable: true,
  })
})
