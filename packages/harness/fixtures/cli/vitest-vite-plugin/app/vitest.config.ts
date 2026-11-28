import { defineConfig } from 'vitest/config'

const VIRTUAL = 'virtual:fixture-greeting'

export default defineConfig({
  plugins: [
    {
      name: 'fixture-virtual-module',
      resolveId(id: string) {
        return id === VIRTUAL ? `\0${VIRTUAL}` : undefined
      },
      load(id: string) {
        return id === `\0${VIRTUAL}`
          ? 'export const greeting = "hello from a virtual module"\n'
          : undefined
      },
    },
    {
      name: 'fixture-replace-marker',
      transform(code: string, id: string) {
        if (!id.endsWith('/marked.ts')) return undefined
        return { code: code.replace('__FIXTURE_MARKER__', '"replaced by a plugin"'), map: null }
      },
    },
  ],
  define: { __FIXTURE_DEFINE__: JSON.stringify('a defined value') },
  test: { name: 'app', include: ['**/*.test.ts'] },
})
