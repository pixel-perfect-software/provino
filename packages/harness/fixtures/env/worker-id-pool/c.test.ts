const id = process.env.JEST_WORKER_ID
const n = Number(id)

test(`JEST_WORKER_ID is a ${typeof id}`, () => {})
test(`JEST_WORKER_ID is a whole number from 1 to 2: ${Number.isInteger(n) && n >= 1 && n <= 2}`, () => {})
test(`JEST_WORKER_ID is listed in the keys of process.env: ${Object.keys(process.env).includes('JEST_WORKER_ID')}`, () => {})
