import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test as base, inject } from 'vitest'

const test = base.extend<{
  fromSetup: string
  fromConfig: string
  absent: string
  nullish: string
}>({
  fromSetup: ['default', { injected: true }],
  fromConfig: ['default', { injected: true }],
  absent: ['default', { injected: true }],
  nullish: ['default', { injected: true }],
})

test('reads what was provided', ({ fromSetup, fromConfig, absent, nullish }) => {
  const key = 'missingKey' as never
  const nestedAgain = inject('nested' as never)
  const seen = {
    injected: {
      fromConfig: inject('fromConfig' as never),
      fromSetup: inject('fromSetup' as never),
      overridden: inject('overridden' as never),
      nullishIsNull: inject('nullish' as never) === null,
      nested: inject('nested' as never),
      missingIsUndefined: inject(key) === undefined,
      isSameObject: Object.is(inject('nested' as never), nestedAgain),
    },
    fixtures: { fromSetup, fromConfig, absent, nullish },
  }
  writeFileSync(join(import.meta.dirname, 'a.json'), `${JSON.stringify(seen)}\n`)
})

// Each file counts its visit on the provided object and notes what it found: `visit-0` alone when
// every file reads its own copy, `visit-0` and `visit-1` when the files share one.
test('counts its visit on the provided object', () => {
  const counter = inject('counter' as never) as { visits: number }
  const before = counter.visits
  counter.visits++
  writeFileSync(join(import.meta.dirname, `visit-${before}.txt`), 'seen\n')
})
