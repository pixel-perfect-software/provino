/** @provino-isolate realm */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

// One line per check, in the order given, in a file next to this one.
const capture = (name: string, checks: Record<string, unknown>): void => {
  writeFileSync(
    join(__dirname, name),
    `${Object.entries(checks)
      .map(([check, value]) => `${check}: ${String(value)}`)
      .join('\n')}\n`,
  )
}

expect.extend({
  toBeEven(received: number) {
    return { pass: received % 2 === 0, message: () => `expected ${received} to be even` }
  },
})

type Forms = Record<string, (...args: unknown[]) => { asymmetricMatch(other: unknown): boolean }>

test('reads what expect.extend adds (extend-values.txt)', () => {
  const forms = expect as unknown as Forms
  const notForms = expect.not as unknown as Forms
  capture('extend-values.txt', {
    'expect.not is an Object': expect.not instanceof Object,
    'expect.toBeEven is a Function': forms.toBeEven instanceof Function,
    'expect.not.toBeEven is a Function': notForms.toBeEven instanceof Function,
    'expect.toBeOdd is a Function': forms.toBeOdd instanceof Function,
    'expect.not.toBeOdd is a Function': notForms.toBeOdd instanceof Function,
    'expect.toBeEven() is an Object': forms.toBeEven() instanceof Object,
    'expect.not.toBeEven() is an Object': notForms.toBeEven() instanceof Object,
    'expect.toBeOdd() is an Object': forms.toBeOdd() instanceof Object,
    'expect.toBeEven() matches 2': forms.toBeEven().asymmetricMatch(2),
    'expect.not.toBeEven() matches 2': notForms.toBeEven().asymmetricMatch(2),
    'expect.toBeOdd() matches 3': forms.toBeOdd().asymmetricMatch(3),
  })
  expect({ n: 4 }).toEqual({ n: forms.toBeEven() })
})
