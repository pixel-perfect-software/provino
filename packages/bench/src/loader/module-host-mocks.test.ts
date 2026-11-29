// B25g: a module mock of an edge the project's module host answers (a Vite plugin's virtual
// module, a plugin's alias) is keyed as the edge is, so it applies: the module-mock registry
// resolves through what the host said, not the raw resolver. Here because the loader may not
// import `@provino/mock` (`test-support.ts`).
import { join } from 'node:path'
import type { ModuleHost } from '@provino/types'
import { expect, test } from 'provino'
import { at, fileWithMocks, loaderFor, VITESTISH, writeTree } from './test-support.ts'

function hostFor(root: string): ModuleHost {
  return {
    resolveId: async (specifier) => {
      if (specifier === 'virtual:answer')
        return { type: 'virtual', id: '\0virtual:answer', file: false }
      if (specifier === 'alias:real') return { type: 'file', path: join(root, 'real.ts') }
      return null
    },
    load: async (id) =>
      id === '\0virtual:answer' ? { code: 'export const answer = 42\n', map: null } : null,
    transform: async () => null,
  }
}

test('a mock of a virtual module and of a plugin alias applies to the edges the host resolved', async () => {
  const root = writeTree({
    'real.ts': "export const real = 'real'\n",
    'entry.test.ts': [
      "mocker.mock('virtual:answer', () => ({ answer: 'mocked virtual' }))",
      "mocker.mock('alias:real', () => ({ real: 'mocked alias' }))",
      "import { answer } from 'virtual:answer'",
      "import { real } from 'alias:real'",
      'export const seen = { answer, real }',
      '',
    ].join('\n'),
  })
  const loader = loaderFor(root, { policy: VITESTISH, moduleHost: hostFor(root) })
  const entry = join(root, 'entry.test.ts')
  const { files } = fileWithMocks(loader, entry, { policy: VITESTISH })
  const { seen } = await files.import<{ seen: unknown }>(entry)
  expect(seen).toEqual({ answer: 'mocked virtual', real: 'mocked alias' })
})

test('importActual of a virtual module asks the host first', async () => {
  const root = writeTree({ 'entry.test.ts': 'export {}\n' })
  const loader = loaderFor(root, { policy: VITESTISH, moduleHost: hostFor(root) })
  const entry = join(root, 'entry.test.ts')
  const { files } = fileWithMocks(loader, entry, { policy: VITESTISH })
  await files.import(entry)
  const actual = await files.importActual<{ answer: number }>(
    'virtual:answer',
    at(root, 'entry.test.ts'),
  )
  expect(actual.answer).toBe(42)
})
