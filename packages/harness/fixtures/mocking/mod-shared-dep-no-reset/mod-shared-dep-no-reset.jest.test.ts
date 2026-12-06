// No jest.resetModules() and no isolateModules: every package is first loaded in this file.
jest.mock('pkg-b', () => ({ who: 'mock-b' }))

test('a package that requires the mocked one', () =>
  observe(
    'a package that requires the mocked one',
    () => (require('pkg-a') as { bWho: string }).bWho,
  ))

test('a package that requires a package that requires the mocked one', () =>
  observe(
    'a package that requires a package that requires the mocked one',
    () => (require('pkg-c') as { aSeesB: string }).aSeesB,
  ))
