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

// Whichever file runs second checks what the first left: a patch of `Array.prototype`, a
// `Math.random` spy its test made and never restored, and one a callback made after the file ended.
type Marked = { realmMarker?: string }

afterAll(() => {
  setTimeout(() => {
    jest.spyOn(Math, 'random').mockReturnValue(0.25)
  }, 0)
})

test('checks, then patches Array.prototype and spies on Math.random (second.txt)', async () => {
  // Long enough for the other file's late callback to have run.
  await new Promise((resolve) => setTimeout(resolve, 50))
  capture('second.txt', {
    "another file's Array.prototype patch":
      (Array.prototype as unknown as Marked).realmMarker !== undefined,
    "Math.random is another file's mock": jest.isMockFunction(Math.random),
  })
  Object.defineProperty(Array.prototype, 'realmMarker', { value: 'second', configurable: true })
  jest.spyOn(Math, 'random').mockReturnValue(0.5)
})
