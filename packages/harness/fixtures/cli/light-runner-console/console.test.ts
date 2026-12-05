// Writes through the console and the two streams; the run shows where each one went.
test('writes to the console and the streams', () => {
  console.log('a console.log line')
  console.warn('a console.warn line')
  process.stdout.write('a process.stdout line\n')
  process.stderr.write('a process.stderr line\n')
})
