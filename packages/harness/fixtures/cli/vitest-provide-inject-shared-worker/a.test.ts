import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inject } from 'vitest'

// Each file counts its visit on the provided object and notes what it found: `visit-0` and
// `visit-1` when the files share one, `visit-0` alone when each reads its own copy.
test('counts its visit on the provided object', () => {
  const counter = inject('counter' as never) as { visits: number }
  const before = counter.visits
  counter.visits++
  writeFileSync(join(import.meta.dirname, `visit-${before}.txt`), 'seen\n')
})
