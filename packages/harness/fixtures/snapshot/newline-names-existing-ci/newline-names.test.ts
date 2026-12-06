// Titles that hold a line break: a template literal, a title built from a slice of a source text,
// a describe name, a hint, and test.each rows.
const source = 'const first = 1\nconst second = 2\r\nconst third = 3\rconst fourth = 4'

test('line one\nline two', () => {
  expect('lf').toMatchSnapshot()
})

test('windows\r\nline', () => {
  expect('crlf').toMatchSnapshot()
  expect('crlf again').toMatchSnapshot('a hint')
})

test('old mac\rline', () => {
  expect('cr').toMatchSnapshot()
})

test('a hint with a break', () => {
  expect('hinted').toMatchSnapshot('hint\nline')
})

test(`printed: ${source.slice(0, 60)}`, () => {
  expect(source.length).toMatchSnapshot()
})

describe('block\nname', () => {
  test('inside', () => {
    expect({ nested: true }).toMatchSnapshot()
  })
})

test.each([['a\nb'], ['c\r\nd'], ['e\rf']])('each %s', (value) => {
  expect(value).toMatchSnapshot()
})

test('a backslash and an n, \\n, is not a break', () => {
  expect('literal').toMatchSnapshot()
})

test.skip('skipped\nline', () => {
  expect('skipped').toMatchSnapshot()
})

test.skip('skipped\r\nwith hint', () => {
  expect('skipped').toMatchSnapshot('h')
})
