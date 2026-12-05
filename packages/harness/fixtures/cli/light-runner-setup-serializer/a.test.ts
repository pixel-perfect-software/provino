// The larger file, so both runners run it first (Jest orders files by size).
// A serializer this file adds itself: the light runner drops it when the file ends.
expect.addSnapshotSerializer({
  test: (value) => value?.kind === 'file',
  serialize: () => 'from a.test.ts',
})

test("a: the setup file's serializer applies", () => {
  expect({ kind: 'setup' }).toMatchInlineSnapshot(`from the setup file`)
})

test('a: its own serializer applies', () => {
  expect({ kind: 'file' }).toMatchInlineSnapshot(`from a.test.ts`)
})
