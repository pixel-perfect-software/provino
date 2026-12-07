// Jest runs this file as CommonJS (Babel turns its `import`s into `require`s), and `probe.mjs`
// as an ES module.
import installed from 'installed-pkg'
import root from 'root-pkg'

type Who = { readonly who: string }
type Probe = { readonly installedWho: string; readonly rootWho: string }

test('an import in a file run as CommonJS gets the deep and the root mock', () => {
  expect([(installed as Who).who, (root as Who).who]).toEqual(['deep-installed', 'root-mock'])
})

test('an ES module importing the same names gets the real packages', async () => {
  const probe = (await import('./probe.mjs')) as Probe
  expect([probe.installedWho, probe.rootWho]).toEqual(['real-installed', 'real-root'])
})
