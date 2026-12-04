const id = process.env.JEST_WORKER_ID

test(`JEST_WORKER_ID in band is a ${typeof id}: ${id}`, () => {})
test(`JEST_WORKER_ID is listed in the keys of process.env: ${Object.keys(process.env).includes('JEST_WORKER_ID')}`, () => {})
