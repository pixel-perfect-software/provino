// Each title is what the test saw, so the golden records it; an error is recorded by its class.
const probe = (read) => {
  try {
    return String(read())
  } catch (error) {
    return `throws ${error?.constructor?.name}`
  }
}

for (const name of ['UIEvent', 'MouseEvent', 'KeyboardEvent', 'FocusEvent']) {
  test(`a ${name} takes the window as its view: ${probe(() => typeof new globalThis[name]('x', { view: window }))}`, () => {})
}
test(`a MouseEvent with the window as its view dispatches: ${probe(() => document.createElement('a').dispatchEvent(new MouseEvent('click', { view: window, bubbles: true, cancelable: true })))}`, () => {})
test(`a UIEvent refuses a view that is not a window: ${probe(() => new UIEvent('x', { view: {} }))}`, () => {})
test(`a UIEvent's view reads as the window: ${probe(() => new UIEvent('x', { view: window }).view === window)}`, () => {})
test(`document.defaultView is the window: ${probe(() => document.defaultView === window)}`, () => {})
test(`Object.prototype.toString of the window: ${probe(() => Object.prototype.toString.call(window))}`, () => {})
test(`the window is an instance of Window: ${probe(() => window instanceof Window)}`, () => {})
test(`the window is an instance of EventTarget: ${probe(() => window instanceof EventTarget)}`, () => {})
