const failing = test.failing ?? test.fails

failing('swallowed mismatch', () => {
  try {
    expect('new value').toMatchSnapshot()
  } catch {
    // a mismatch that threw is caught here
  }
})

failing('swallowed inline mismatch', () => {
  try {
    expect(2).toMatchInlineSnapshot(`1`)
  } catch {
    // a mismatch that threw is caught here
  }
})

failing('mismatch then a missing snapshot', () => {
  expect('changed').toMatchSnapshot()
  expect('later').toMatchSnapshot()
})
