// Each title holds what the file's globals are, so the golden records them.
const nodeBlob = require('node:buffer').Blob
const nodeFile = require('node:buffer').File

test(`Blob is Node's: ${Blob === nodeBlob}`, () => {})
test(`File is Node's: ${File === nodeFile}`, () => {})
test(`File extends Blob: ${File.prototype instanceof Blob}`, () => {})

test('a Blob appended to a FormData comes back as a Blob', () => {
  const formData = new FormData()
  formData.append('resume', new Blob(['content'], { type: 'text/plain' }))
  expect(formData.get('resume')).toBeInstanceOf(Blob)
})

test('a Blob in a FormData built with the window File is still a Blob', () => {
  const formData = new FormData()
  formData.append('resume', new Blob(['content'], { type: 'text/plain' }), 'resume.txt')
  const entry = formData.get('resume')
  expect(entry).toBeInstanceOf(Blob)
  expect(entry).toBeInstanceOf(nodeFile)
})

test(`the entry's class: ${(() => {
  const formData = new FormData()
  formData.append('a', new Blob(['x']))
  const entry = formData.get('a')
  return `Node's File ${entry instanceof nodeFile}, Node's Blob ${entry instanceof nodeBlob}`
})()}`, () => {})
