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
      nullish: inject('nullish' as never) ?? 'null',
      nested: inject('nested' as never),
      missing: inject(key) ?? 'undefined',
      isSameObject: Object.is(inject('nested' as never), nestedAgain),
    },
    fixtures: { fromSetup, fromConfig, absent, nullish },
  }
  writeFileSync(join(import.meta.dirname, 'b.json'), `${JSON.stringify(seen)}\n`)
})
