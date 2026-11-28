import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export default function setup(project: { provide: (key: string, value: unknown) => void }) {
  let seen: unknown = null
  try {
    project.provide('callback', () => 1)
  } catch (error) {
    const caught = error as Error & { cause?: { name?: string } }
    seen = { name: caught.name, message: caught.message, cause: caught.cause?.name ?? null }
  }
  writeFileSync(join(import.meta.dirname, 'error.json'), `${JSON.stringify(seen)}\n`)
}
