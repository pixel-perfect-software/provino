declare const __log: (line: string) => void

const read = (key: string): string => {
  const global = globalThis as unknown as Record<string, unknown>
  return key in global ? String(global[key]) : '(absent)'
}

const report = (title: string): void => {
  const keys = ['currentTestName', 'onlyFirst', 'fromSecond', 'fnStarts']
  __log(`${title}: ${keys.map((key) => `${key}=${read(key)}`).join(' ')}`)
}

test('first', () => report('first'))
test('second', () => report('second'))
test('third', () => {
  ;(globalThis as unknown as { currentTestName: string }).currentTestName = 'written by third'
  report('third')
})
afterAll(() => report('afterAll'))
