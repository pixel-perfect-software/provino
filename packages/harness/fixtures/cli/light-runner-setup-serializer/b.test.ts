test("b: the setup file's serializer still applies", () => {
  expect({ kind: 'setup' }).toMatchInlineSnapshot(`from the setup file`)
})

test("b: a.test.ts's serializer does not", () => {
  expect({ kind: 'file' }).toMatchInlineSnapshot(`
    {
      "kind": "file",
    }
  `)
})
