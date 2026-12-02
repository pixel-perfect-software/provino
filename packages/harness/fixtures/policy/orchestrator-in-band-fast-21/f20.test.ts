// Names its test after where it runs.
const { where } = require('./where.ts') as { where: () => string }

test(`f20 runs in: ${where()}`, () => {})
