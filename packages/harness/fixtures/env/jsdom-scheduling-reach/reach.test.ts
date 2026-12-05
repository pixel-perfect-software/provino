// Jest runs this file as CommonJS.
const { createServer } = require('node:http') as typeof import('node:http')

// A package that picks its scheduler as it loads looks at these, in this order.
const pick = (): string => {
  if (typeof setImmediate === 'function') return 'setImmediate'
  if (typeof MessageChannel !== 'undefined') return 'MessageChannel'
  return 'setTimeout'
}

// What a test's code sees of Node's scheduling globals, wherever it runs from.
const seen = (): string =>
  [typeof setImmediate, typeof clearImmediate, typeof MessageChannel].join(' ')

test(`a scheduler picked here uses ${pick()}`, () => {})

test("jsdom's FileReader still completes", async () => {
  const text = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(new Blob(['hello']))
  })
  expect(text).toBe('hello')
})

test('a timer set with setTimeout fires', async () => {
  await new Promise((resolve) => setTimeout(resolve, 1))
})

test('a listener jsdom calls from dispatchEvent sees none of them', () => {
  let inListener = ''
  document.body.addEventListener('ping', () => {
    inListener = seen()
  })
  document.body.dispatchEvent(new Event('ping'))
  expect(inListener).toBe('undefined undefined undefined')
})

test("a FileReader's onload, which jsdom calls, sees none of them", async () => {
  const inOnload = await new Promise<string>((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(seen())
    reader.readAsText(new Blob(['hello']))
  })
  expect(inOnload).toBe('undefined undefined undefined')
})

test('a requestAnimationFrame callback, which jsdom calls, sees none of them', async () => {
  const inFrame = await new Promise<string>((resolve) =>
    requestAnimationFrame(() => resolve(seen())),
  )
  expect(inFrame).toBe('undefined undefined undefined')
})

/** A GET through jsdom's XMLHttpRequest to a server of the test's own: jsdom ends the request from a setImmediate. */
async function fetchThroughJsdom(): Promise<string> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Access-Control-Allow-Origin': '*' })
    response.end('pong')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const { port } = server.address() as import('node:net').AddressInfo
    return await new Promise<string>((resolve, reject) => {
      const request = new XMLHttpRequest()
      request.onload = () => resolve(request.responseText)
      request.onerror = () => reject(new Error('the request failed'))
      request.open('GET', `http://127.0.0.1:${port}/`)
      request.send()
    })
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test("jsdom's XMLHttpRequest completes", async () => {
  expect(await fetchThroughJsdom()).toBe('pong')
})

// Last: it leaves its assignment on the window for the rest of the file.
test("a setImmediate the test assigns is the test's, and jsdom's own code doesn't call it", async () => {
  const polyfill = jest.fn()
  ;(globalThis as Record<string, unknown>).setImmediate = polyfill
  expect(setImmediate).toBe(polyfill)
  expect(await fetchThroughJsdom()).toBe('pong')
  expect(polyfill).not.toHaveBeenCalled()
})
