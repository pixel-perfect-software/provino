import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { probe } from 'probe'

const lines = await probe()

test('an ES module package sees the module builtin through import', () => {
  expect(lines.length).toBe(8)
  writeFileSync(
    fileURLToPath(new URL('./observations.txt', import.meta.url)),
    `${lines.join('\n')}\n`,
  )
})
