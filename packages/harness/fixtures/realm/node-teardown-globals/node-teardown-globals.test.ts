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

type Global = Record<string, unknown>
const held = { kept: 'yes' }
;(globalThis as Global).__realmHeld = held

function read(get: () => unknown): string {
  try {
    return String(get())
  } catch (error) {
    return `throws ${(error as Error).name}`
  }
}

// Long after the runner tears the environment down; Jest waits for the timer before it exits.
afterAll(() => {
  setTimeout(() => {
    const global = globalThis as Global
    capture('teardown.txt', {
      'typeof expect': read(() => typeof global.expect),
      'typeof test': read(() => typeof global.test),
      'typeof process': read(() => typeof global.process),
      'typeof setTimeout': read(() => typeof global.setTimeout),
      'typeof Buffer': read(() => typeof global.Buffer),
      'typeof Array': read(() => typeof global.Array),
      'typeof the held object': read(() => typeof global.__realmHeld),
      "the held object's property": read(() => held.kept),
    })
  }, 200)
})

test('leaves a timer for after teardown (teardown.txt)', () => {})
