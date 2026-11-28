describe('alpha', () => {
  test('one', () => {})
  test.skip('skipped', () => {})
  test.todo('todo')
  describe('inner', () => {
    test('three slow', () => {})
  })
})

test('top level', () => {})
