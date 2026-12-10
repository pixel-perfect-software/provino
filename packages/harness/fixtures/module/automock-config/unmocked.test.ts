type Utils = { authorize: () => unknown; LIMIT: number }

jest.unmock('./utils.cjs')

test('jest.unmock gives the real module under the config', () => {
  const utils: Utils = require('./utils.cjs')
  expect(jest.isMockFunction(utils.authorize)).toBe(false)
  expect(utils.authorize()).toBe('real authorize')
})
