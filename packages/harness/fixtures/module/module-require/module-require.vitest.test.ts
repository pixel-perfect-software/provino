import probe from './probe.cjs'

vi.mock('./mocked.cjs', () => ({ default: { which: 'mocked' }, which: 'mocked' }))

test('typeofRequire', () =>
  observe('module-require.typeofRequire', () => (probe as Record<string, unknown>).typeofRequire))

test('sameAsRequire', () =>
  observe('module-require.sameAsRequire', () => (probe as Record<string, unknown>).sameAsRequire))

test('ownProperty', () =>
  observe('module-require.ownProperty', () => (probe as Record<string, unknown>).ownProperty))

test('enumerable', () =>
  observe('module-require.enumerable', () => (probe as Record<string, unknown>).enumerable))

test('builtinThroughCall', () =>
  observe(
    'module-require.builtinThroughCall',
    () => (probe as Record<string, unknown>).builtinThroughCall,
  ))

test('siblingSameInstance', () =>
  observe(
    'module-require.siblingSameInstance',
    () => (probe as Record<string, unknown>).siblingSameInstance,
  ))

test('mockedModule', () =>
  observe('module-require.mockedModule', () => (probe as Record<string, unknown>).mockedModule))
