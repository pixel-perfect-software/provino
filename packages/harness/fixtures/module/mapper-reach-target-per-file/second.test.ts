// The second file on the worker: the same tests as the other file, so whichever runs second
// shows whether the mapped package kept the first file's state.
type Store = {
  readonly copy: string
  readonly registry: Map<string, number>
  next(): number
  depNext(): number
}

const store = require('store') as Store
const user = require('store-user') as { readonly store: Store }

test('the test file and a package that requires the mapped name get one mapped copy', () => {
  expect(store.copy).toBe('mapped')
  expect(user.store).toBe(store)
})

test('a package that requires the mapped name wrote into a fresh copy', () => {
  expect(store.registry.get('user')).toBe(1)
})

test('the mapped package and a file of its own package start fresh', () => {
  expect(store.next()).toBe(1)
})

test('a dependency only the mapped package imports starts fresh', () => {
  expect(store.depNext()).toBe(1)
})
