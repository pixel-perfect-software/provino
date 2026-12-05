import probe from './probe.cjs'

vi.mock('./mocked.cjs', () => ({ default: { which: 'mocked' }, which: 'mocked' }))

const seen = probe as Record<string, unknown>

test('typeofRequire', () => observe('module-require.typeofRequire', () => seen.typeofRequire))

test('sameAsRequire', () => observe('module-require.sameAsRequire', () => seen.sameAsRequire))

test('ownProperty', () => observe('module-require.ownProperty', () => seen.ownProperty))

test('enumerable', () => observe('module-require.enumerable', () => seen.enumerable))

test('builtinThroughCall', () =>
  observe('module-require.builtinThroughCall', () => seen.builtinThroughCall))

test('siblingSameInstance', () =>
  observe('module-require.siblingSameInstance', () => seen.siblingSameInstance))

test('mockedModule', () => observe('module-require.mockedModule', () => seen.mockedModule))
