// A manual mock that requires its own name, with no mock call.
test('a manual mock that requires its own name gets the real package', () => {
  expect((require('installed-pkg') as { who: string }).who).toBe('mock over real-installed')
})

test('one whose package is not installed finds nothing', () => {
  expect((require('absent-pkg') as { found: string }).found).toBe('nothing')
})
