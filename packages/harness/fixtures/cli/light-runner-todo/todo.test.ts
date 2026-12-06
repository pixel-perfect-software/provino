// A todo between two hooks: the next test reads which hooks ran before it.
const calls: string[] = []

beforeEach(() => {
  calls.push('beforeEach')
})

afterEach(() => {
  calls.push('afterEach')
})

test.todo('a todo')

test('the hooks ran around the todo', () => {
  expect(calls).toEqual(['beforeEach', 'afterEach', 'beforeEach'])
})
