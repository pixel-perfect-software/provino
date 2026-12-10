// The module the test mocks with jest.createMockFromModule.
export const shape = {
  list: [1, 2],
  nested: { a: 1 },
  pattern: /x/g,
  when: new Date(0),
  call(): number {
    return 1
  },
}

export class Thing {
  method(): number {
    return 1
  }
}
