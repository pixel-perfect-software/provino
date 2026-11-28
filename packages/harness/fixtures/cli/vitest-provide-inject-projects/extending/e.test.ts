import { appendFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { inject } from 'vitest'

test('reads what its project was given', () => {
  const read = (key: string) => inject(key as never) ?? 'undefined'
  const seen = {
    file: basename(import.meta.filename),
    shared: read('shared'),
    overridden: read('overridden'),
    own: read('own'),
  }
  appendFileSync(join(import.meta.dirname, '..', 'runs.jsonl'), `${JSON.stringify(seen)}\n`)
})
