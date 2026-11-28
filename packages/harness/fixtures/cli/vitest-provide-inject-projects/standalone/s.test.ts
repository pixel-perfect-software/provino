import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inject, test } from 'vitest'

test('reads what its project was given', () => {
  const read = (key: string) => {
    const value = inject(key as never)
    return value === undefined ? '<undefined>' : value
  }
  const seen = {
    shared: read('shared'),
    overridden: read('overridden'),
    own: read('own'),
    fromRootSetup: read('fromRootSetup'),
  }
  writeFileSync(join(import.meta.dirname, '..', 'standalone.json'), `${JSON.stringify(seen)}\n`)
})
