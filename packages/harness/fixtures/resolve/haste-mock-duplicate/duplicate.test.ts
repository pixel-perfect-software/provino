// A mock name two `__mocks__` files share: which one Jest serves follows its crawl order.
test('a duplicate mock name still serves one of the files', () => {
  expect(['one', 'two']).toContain((require('dup') as { readonly who: string }).who)
})
