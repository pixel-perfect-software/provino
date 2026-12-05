// The test file and `consumer` both require `dual`; each title names what the edge got.
interface Dual {
  readonly Token: new () => object
  readonly entry: string
}
interface Consumer {
  readonly dual: Dual
  readonly make: () => object
}
const load = (name: string): unknown => require(name)
const dual = load('dual') as Dual
const consumer = load('consumer') as Consumer

test(`the test file's require resolves to the ${dual.entry} entry`, () => {
  expect(typeof dual.entry).toBe('string')
})
test('a package that requires it too gets the same copy', () => {
  expect(consumer.dual).toBe(dual)
})
test("an object that package makes is an instance of the test file's class", () => {
  expect(consumer.make()).toBeInstanceOf(dual.Token)
})
