describe('outer', () => {
  describe('inner', () => {
    it('adds', () => {
      console.log('out <tag> & "quoted"')
      console.error('err line')
      expect(1 + 1).toBe(2)
    })
  })
  it.skip('skipped one', () => {})
  it.todo('todo one')
})

it('top level', () => {})
