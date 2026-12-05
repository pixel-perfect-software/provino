// The larger file, so both runners run it first (Jest orders files by size): the worker's setup
// throws while this file starts, so its test never runs and the file fails. The next file, b.test.ts,
// sets the worker up again from the first setup file, and its title says how often each setup's
// default export was called by then.
test('a: never runs, since the setup failed before this file collected', () => {
  expect(true).toBe(true)
})
