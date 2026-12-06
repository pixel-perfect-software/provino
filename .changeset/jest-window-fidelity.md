---
'provino': patch
'@provino/dialect-jest': patch
'@provino/env-shared': patch
---

A Jest project's jsdom file sees three more things as Jest's window does. `window.event` is jsdom's live getter again after a test assigns it and then puts back the descriptor it saved (React's development build does this around every event it dispatches), so a stale event no longer makes later updates discrete. `new MouseEvent('click', { view: window })` and the other UI events take the window as their view instead of throwing "member view is not of type Window". `AbortController` and `AbortSignal` are the window's own, so a signal with a listener equals a fresh one under `toEqual`, while Node's own code still reads Node's pair: in an environment that puts Node's `fetch` and `Request` on the window, a `Request`'s signal is Node's and another `Request` or `fetch` accepts it. `populateGlobal` has a new `replaceableAccessors` option, and `linkWindowImpl` is new beside `linkWindowRoots`.
