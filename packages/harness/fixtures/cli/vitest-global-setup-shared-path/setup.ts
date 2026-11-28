import { appendFileSync } from 'node:fs'
import { join } from 'node:path'

export default function setup(project: {
  provide: (key: string, value: unknown) => void
  name: string
}) {
  appendFileSync(join(import.meta.dirname, 'setups.txt'), `${project.name}\n`)
  project.provide('setupFor', project.name)
}
