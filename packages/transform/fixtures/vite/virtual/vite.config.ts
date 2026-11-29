// A virtual module (resolveId to a \0 id, then load) and a plugin that asks for the module graph,
// which a test run has none of.
const VIRTUAL = 'virtual:fixture'

export default {
  plugins: [
    {
      name: 'fixture-virtual',
      resolveId(id: string) {
        return id === VIRTUAL ? `\0${VIRTUAL}` : undefined
      },
      load(id: string) {
        return id === `\0${VIRTUAL}` ? 'export const value = 42\n' : undefined
      },
    },
    {
      name: 'fixture-module-graph',
      transform(this: { getModuleInfo(id: string): unknown }, code: string, id: string) {
        if (!id.endsWith('/graph.ts')) return undefined
        this.getModuleInfo(id)
        return code
      },
    },
  ],
}
