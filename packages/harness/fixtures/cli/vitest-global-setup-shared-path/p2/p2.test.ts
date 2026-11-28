import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inject, test } from 'vitest'

test('reads what the shared setup gave its project', () => {
  const seen = { setupFor: inject('setupFor' as never) }
  writeFileSync(join(import.meta.dirname, '..', 'p2.json'), `${JSON.stringify(seen)}\n`)
})
