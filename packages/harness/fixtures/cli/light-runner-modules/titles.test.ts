// Titles built from a function's source text: the test file is not rewritten, so the text is the
// file's own.
import { add } from './math.ts'

const checks = [() => add(1, 2), () => add(2, 3)]

for (const check of checks) {
  test(check.toString(), () => {
    expect(typeof check()).toBe('number')
  })
}
