function withCause(message: string, cause: unknown): Error {
  return new Error(message, { cause })
}

test('a cause that is null, read from a getter', () => {
  const error = new Error('null cause')
  Object.defineProperty(error, 'cause', { get: () => null })
  throw error
})

test('a cause that is present and undefined', () => {
  throw withCause('undefined cause', undefined)
})

test('a cause that is a string', () => {
  throw withCause('string cause', 'the reason')
})

test('a cause that is a number', () => {
  throw withCause('number cause', 42)
})

test('a cause that is a plain object', () => {
  throw withCause('object cause', { reason: 'plain' })
})

test('a cause that is an error', () => {
  throw withCause('error cause', new TypeError('inner'))
})

test('an error whose cause is an error whose cause is a string', () => {
  throw withCause('outer', withCause('middle', 'root reason'))
})

test('an error whose cause is an error whose cause is a number', () => {
  throw withCause('outer', withCause('middle', 7))
})

test('an error whose cause is an error whose cause is null', () => {
  throw withCause('outer', withCause('middle', null))
})
