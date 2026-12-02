const fs = process.getBuiltinModule('node:fs')

test('appends its file name to order.txt', () => {
  fs.appendFileSync('order.txt', 'long.test.ts\n')
})
