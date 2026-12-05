// Each title holds what the file's globals are, or what a Node `FormData` gave back, so the golden
// records them. The environment hands the window Node's `Blob`, `FormData` and `Response`, and
// leaves the window's own `File` (jsdom's, which extends jsdom's `Blob`).
const { Blob: NodeBlob, File: NodeFile } = require('node:buffer')

/** Which classes `value` is an instance of: Node's `File` and `Blob`, and the test's `File`. */
function classes(value: unknown): string {
  return `Node's File ${value instanceof NodeFile}, Node's Blob ${value instanceof NodeBlob}, the test's File ${value instanceof File}`
}

/** What a Node `FormData` hands back for `value` appended under one name, with `filename` if given. */
function formDataEntry(value: unknown, ...filename: [string] | []): unknown {
  const formData = new FormData()
  formData.append('a', value as Blob, ...filename)
  return formData.get('a')
}

/** The name of what `run` throws (read off the error, which may be of another realm's class). */
function thrown(run: () => unknown): string {
  try {
    run()
    return 'nothing'
  } catch (error) {
    return String((error as { name?: unknown }).name)
  }
}

test(`Blob is Node's: ${Blob === NodeBlob}`, () => {})
test(`File is Node's: ${File === NodeFile}`, () => {})
test(`File extends Blob: ${File.prototype instanceof Blob}`, () => {})

test('a Blob appended to a FormData comes back as a Blob', () => {
  expect(formDataEntry(new Blob(['content'], { type: 'text/plain' }))).toBeInstanceOf(Blob)
})

test(`an appended Blob's entry: ${classes(formDataEntry(new Blob(['x'])))}`, () => {})

test(`a Blob appended with a filename: ${(() => {
  const entry = formDataEntry(new Blob(['content'], { type: 'text/plain' }), 'resume.txt') as File
  return `${classes(entry)}, name ${entry.name}, type ${entry.type}`
})()}`, () => {})

test(`a File the test makes: ${classes(new File(['x'], 'a.txt'))}`, () => {})

test(`a File the test makes, appended: ${(() => {
  const entry = formDataEntry(new File(['x'], 'a.txt'))
  return typeof entry === 'string' ? `the string ${entry}` : classes(entry)
})()}`, () => {})

test(`a File the test makes, appended with a filename, throws: ${thrown(() =>
  formDataEntry(new File(['x'], 'a.txt'), 'b.txt'),
)}`, () => {})

test("a multipart body read by Response.formData gives a file part as Node's File", async () => {
  const body = [
    '--x',
    'Content-Disposition: form-data; name="a"; filename="a.txt"',
    'Content-Type: text/plain',
    '',
    'content',
    '--x--',
    '',
  ].join('\r\n')
  const response = new Response(body, {
    headers: { 'content-type': 'multipart/form-data; boundary=x' },
  })
  const entry = (await response.formData()).get('a') as File
  expect(classes(entry)).toBe("Node's File true, Node's Blob true, the test's File false")
  expect(entry.name).toBe('a.txt')
})

test('a stack formatter that returns the frames changes none of it', () => {
  const previous = Error.prepareStackTrace
  Error.prepareStackTrace = (_error, frames) => frames
  try {
    expect(typeof File).toBe('function')
    expect(File === NodeFile).toBe(false)
    expect(formDataEntry(new Blob(['x']))).toBeInstanceOf(NodeFile)
  } finally {
    Error.prepareStackTrace = previous
  }
})
