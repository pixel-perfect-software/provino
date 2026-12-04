import { writeFileSync } from 'node:fs'

// A frame's file, line and column, with or without a function name before it.
const PLACE = /\(?([^()\s]+):(\d+):(\d+)\)?$/

/** The frames a dev-warning helper's filter drops: the runner's, Node's and the engine's. */
function dropped(line: string): boolean {
  return (
    line.includes('node:internal/') ||
    line.includes('node_modules/jest') ||
    line.includes('node_modules/@jest') ||
    /\((?:native|<anonymous>)\)\s*$/.test(line)
  )
}

/** This file's directory, the project's root, read off this file's own frame. */
function root(): string {
  const own = (new Error().stack ?? '').split('\n').find((line) => line.includes(' at ')) ?? ''
  const file = PLACE.exec(own.trim())?.[1] ?? ''
  return file.slice(0, file.lastIndexOf('/') + 1)
}

/**
 * The frames below the caller of this function that the filter leaves: a frame in the project as
 * its root-relative file and line, any other as `<outside>`.
 */
export function framesBelow(): string[] {
  const base = root()
  const lines = (new Error().stack ?? '').split('\n').filter((line) => line.includes(' at '))
  return lines
    .slice(1)
    .filter((line) => !dropped(line))
    .map((line) => {
      const place = PLACE.exec(line.trim())
      const file = place?.[1] ?? ''
      return file.startsWith(base) && !file.includes('/node_modules/')
        ? `${file.slice(base.length)}:${place?.[2]}`
        : '<outside>'
    })
}

/** Writes what the tests found to `frames.json` in the project's root. */
export function writeFrames(seen: Record<string, unknown>): void {
  writeFileSync(`${root()}frames.json`, `${JSON.stringify(seen, null, 2)}\n`)
}
