jest.mock('./mocked.cjs', () => ({ which: 'mocked' }))

const probe = require('./probe.cjs') as Record<string, unknown>

test('typeofRequire', () => observe('module-require.typeofRequire', () => probe.typeofRequire))

test('sameAsRequire', () => observe('module-require.sameAsRequire', () => probe.sameAsRequire))

test('ownProperty', () => observe('module-require.ownProperty', () => probe.ownProperty))

test('enumerable', () => observe('module-require.enumerable', () => probe.enumerable))

test('builtinThroughCall', () =>
  observe('module-require.builtinThroughCall', () => probe.builtinThroughCall))

test('siblingSameInstance', () =>
  observe('module-require.siblingSameInstance', () => probe.siblingSameInstance))

test('mockedModule', () => observe('module-require.mockedModule', () => probe.mockedModule))
