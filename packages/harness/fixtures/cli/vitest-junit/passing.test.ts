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

it('annotates', async ({ annotate }) => {
  await annotate('a <note> & "more"', 'notice')
  await annotate('second one', 'custom-kind')
})

it('skips itself', (context) => {
  context.skip()
})
