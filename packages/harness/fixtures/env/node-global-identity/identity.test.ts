const probe = (read) => {
  try {
    return String(read())
  } catch (error) {
    return `throws ${error?.constructor?.name}`
  }
}

test(`globalThis.constructor.name: ${probe(() => globalThis.constructor.name)}`, () => {})
test(`Object.prototype.toString of the global: ${probe(() => Object.prototype.toString.call(globalThis))}`, () => {})
test(`the global's Symbol.toStringTag: ${probe(() => globalThis[Symbol.toStringTag])}`, () => {})
test(`own constructor on the global: ${probe(() => Object.hasOwn(globalThis, 'constructor'))}`, () => {})
test(`own Symbol.toStringTag on the global: ${probe(() => Object.hasOwn(globalThis, Symbol.toStringTag))}`, () => {})
