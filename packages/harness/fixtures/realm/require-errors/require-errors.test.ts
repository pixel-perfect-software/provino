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

function caught(load: () => unknown): unknown {
  try {
    load()
  } catch (error) {
    return error
  }
  return undefined
}

function described(error: unknown): string {
  const value = error as { name?: unknown; code?: unknown; constructor?: unknown }
  return [
    `Error ${error instanceof Error}`,
    `SyntaxError ${error instanceof SyntaxError}`,
    `name ${String(value.name)}`,
    `code ${String(value.code)}`,
    `constructor is Error ${value.constructor === Error}`,
  ].join(', ')
}

test('reads what a failed require throws (require-errors.txt)', () => {
  capture('require-errors.txt', {
    'a missing module': described(caught(() => require('./does-not-exist'))),
    'a file that does not parse': described(caught(() => require('./broken'))),
  })
})
