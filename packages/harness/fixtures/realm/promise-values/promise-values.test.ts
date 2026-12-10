/** @provino-isolate realm */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

// One line per check, in the order given, in a file next to this one.
const capture = (name: string, checks: Record<string, unknown>): void => {
  writeFileSync(
    join(__dirname, name),
    `${Object.entries(checks)
      .map(([check, value]) => `${check}: ${String(value)}`)
      .join('\n')}\n`,
  )
}

test('reads the promises the runner returns (promise-values.txt)', async () => {
  const resolves = expect(Promise.resolve(1)).resolves.toBe(1)
  const rejects = expect(Promise.reject(new Error('x'))).rejects.toThrow('x')
  const isolated = jest.isolateModulesAsync(async () => {})
  const own = (async () => {})()
  capture('promise-values.txt', {
    '.resolves is a Promise': resolves instanceof Promise,
    '.rejects is a Promise': rejects instanceof Promise,
    'jest.isolateModulesAsync() is a Promise': isolated instanceof Promise,
    "an async function's result is a Promise": own instanceof Promise,
    "a .resolves prototype is the test's": Object.getPrototypeOf(resolves) === Promise.prototype,
  })
  await Promise.all([resolves, rejects, isolated, own])
})
