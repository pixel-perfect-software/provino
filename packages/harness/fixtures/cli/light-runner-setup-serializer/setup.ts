// Runs once per worker: the serializer it adds stays for every test file.
expect.addSnapshotSerializer({
  test: (value) => value?.kind === 'setup',
  serialize: () => 'from the setup file',
})
