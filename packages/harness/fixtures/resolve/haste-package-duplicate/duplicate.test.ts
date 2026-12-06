// A name two package.json files share gets no package fallback.
test('a name two packages share stays missing', () => {
  expect(() => require('dup/extra')).toThrow("Cannot find module 'dup/extra'")
})

test('a name registered once still falls back', () => {
  expect((require('single/extra') as { readonly which: string }).which).toBe('single')
})
