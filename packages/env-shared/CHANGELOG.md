# @provino/env-shared

## 1.0.0-rc.1

### Patch Changes

- Updated dependencies [665f4e8]
  - @provino/types@1.0.0-rc.1

## 1.0.0-rc.0

### Patch Changes

- 088dffb: A Jest environment class (`jest-environment-jsdom`, `jest-fixed-jsdom`, a project's own) now runs a test file only in a vm context of its own, as Jest runs it, which is how `provino jest` runs every file. A `provino.config` with `dialect: 'jest'` that sets `isolation` to `none` or `registry` can no longer put one on the worker's global: a file with any `@jest-environment` docblock (`node` included, which resolves to `jest-environment-node`'s class) fails with `ORCH_BAD_ENVIRONMENT`, naming the file, the environment and the tier, and a project that names one at those tiers is refused when its config loads (`CONFIG_UNSUPPORTED`). A `runner: 'jest-light-runner'` project now ignores a `@jest-environment` docblock, as that runner does, so the file runs in the worker's Node global. `provino jest` on Jest's own runner, and native and Vitest projects, run as before.
  
  `@provino/env-shared` drops the `populateGlobal` options and the helpers only the removed Jest adapter path used (`selfReferences`, `selfReferenceAccessors`, `nodeInternalKeys`, `ownKeysOnly`, `replaceableAccessors`, `keepStatics`, `callerFileName`, `linkWindowImpl`, `linkWindowIdentity`).
- 45149ce: `provino jest` on a window environment that hands the window Node's `Blob` and `FormData` (an environment that respects Node's globals) now gives Node's own code Node's `File`, as Jest does: a `Blob` appended to a `FormData` reads back as an instance of the test's `Blob`, and `Response.formData()` on a multipart body with a file part no longer throws. The test still sees the window's `File`.
- f482712: A Jest project's jsdom file sees three more things as Jest's window does. `window.event` is jsdom's live getter again after a test assigns it and then puts back the descriptor it saved (React's development build does this around every event it dispatches), so a stale event no longer makes later updates discrete. `new MouseEvent('click', { view: window })` and the other UI events take the window as their view instead of throwing "member view is not of type Window". `AbortController` and `AbortSignal` are the window's own, so a signal with a listener equals a fresh one under `toEqual`, while Node's own code still reads Node's pair: in an environment that puts Node's `fetch` and `Request` on the window, a `Request`'s signal is Node's and another `Request` or `fetch` accepts it.
- fd02c36: A Jest project's jsdom file sees `window`, `self`, `top` and `parent` as getters on the global, so `jest.spyOn(globalThis, 'window', 'get')` works (it failed with "Property `window` does not have access type get"). This matches older jest-environment-jsdom (jsdom 20, all four configurable). It is more permissive than Jest 30.5's jsdom for `window` and `top`, which are not configurable there: the getters stay configurable so each file's global is restored. `self` and `parent` get a setter that replaces the property where the window has one, as jsdom's do.
- b37885d: Under `provino jest`, a jsdom file's global reads as the window: `globalThis.constructor.name` is `Window`, `Object.prototype.toString.call(globalThis)` is `[object Window]`, and pretty-format prints the window as `[Window]`, as in Jest. `globalThis instanceof Window` is still false.
- Updated dependencies [c3a230c]
- Updated dependencies [8495983]
- Updated dependencies [542f3f4]
- Updated dependencies [2158688]
- Updated dependencies [8e66090]
- Updated dependencies [2928bc3]
- Updated dependencies [4f3139c]
- Updated dependencies [b167971]
- Updated dependencies [f447b25]
- Updated dependencies [f27aa18]
- Updated dependencies [017bf4a]
- Updated dependencies [525ed98]
- Updated dependencies [088dffb]
- Updated dependencies [c38ab86]
- Updated dependencies [e6d8b83]
- Updated dependencies [0414817]
- Updated dependencies [dda2d14]
- Updated dependencies [60ccaed]
- Updated dependencies [84a4a4a]
- Updated dependencies [b34eee9]
- Updated dependencies [c334a43]
- Updated dependencies [1ed4b05]
- Updated dependencies [d642848]
- Updated dependencies [d941885]
- Updated dependencies [f6b6be1]
- Updated dependencies [be61d22]
- Updated dependencies [e9f7148]
- Updated dependencies [efa4b06]
- Updated dependencies [5ff51fb]
- Updated dependencies [7869515]
- Updated dependencies [6890dab]
- Updated dependencies [d6f000d]
- Updated dependencies [845fc0f]
  - @provino/types@1.0.0-rc.0

## 0.1.0

### Patch Changes

- cb4e5c6: Native and Vitest-dialect projects accept jsdom 26 to 31 (the `jsdom` peer range is now `>=26 <32`). jsdom 31 needs Node 22.22.2, 24.15 or later, which is jsdom's own requirement. Under jsdom 31, `new DOMRect(0, 0, 1, 1).toJSON()` and `performance.toJSON()` are built in the window's realm, so they were no `Object` in a test and failed `toStrictEqual` against a literal; the environment now copies a `toJSON()` result into an `Object` of the test's realm, as in Jest. A Vitest-dialect project is unchanged.
- 519a96a: A jsdom node is an instance of the test's own `Object`, and a `DOMException` of its `Error`, as in Jest: `document.createElement('div') instanceof Object` is true under `provino jest` and in a native project. jsdom roots `EventTarget.prototype` and `DOMException.prototype` in the window's own built-ins, which the test, running in the worker's realm, doesn't share; the environment now roots them in the worker's after it puts the window on the global. The `orchestrator` policy slice gains `windowIntrinsics` (`'worker' | 'window'`: neutral and Jest `worker`, Vitest `window`), and `EnvironmentSetupContext` gains `windowIntrinsics`, which `jsdomEnvironment` and the Jest environment adapter read. Code jsdom runs inside the window (a `<script>`) now sees those nodes outside its own `Object`.
- Updated dependencies [43cab28]
- Updated dependencies [921fde7]
- Updated dependencies [514f338]
- Updated dependencies [bb82b45]
- Updated dependencies [8660a21]
- Updated dependencies [cfb5974]
- Updated dependencies [22f6272]
- Updated dependencies [ad3db57]
- Updated dependencies [063753f]
- Updated dependencies [dbe800f]
- Updated dependencies [28c95d9]
- Updated dependencies [5a4dce2]
- Updated dependencies [a0569b8]
- Updated dependencies [9f7b73d]
- Updated dependencies [7daea04]
- Updated dependencies [c730222]
- Updated dependencies [ba5e5f7]
- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
- Updated dependencies [e79a080]
- Updated dependencies [f6e0ab6]
- Updated dependencies [73dbb1b]
- Updated dependencies [983f094]
- Updated dependencies [0b12a9f]
- Updated dependencies [7c3711a]
- Updated dependencies [4feaef4]
- Updated dependencies [a9571da]
- Updated dependencies [26ed357]
- Updated dependencies [26ed357]
- Updated dependencies [ddb10bf]
- Updated dependencies [646c3e3]
- Updated dependencies [646c3e3]
- Updated dependencies [4534450]
- Updated dependencies [475232b]
- Updated dependencies [5ec4d3b]
- Updated dependencies [209f097]
- Updated dependencies [3872fb2]
- Updated dependencies [14850e9]
- Updated dependencies [7a650ed]
- Updated dependencies [c5230cd]
- Updated dependencies [493ebff]
- Updated dependencies [929e910]
- Updated dependencies [09fc2b2]
- Updated dependencies [a43cb01]
- Updated dependencies [f7a629d]
- Updated dependencies [f7a629d]
- Updated dependencies [d015c8e]
- Updated dependencies [a602762]
- Updated dependencies [519a96a]
- Updated dependencies [dd8b08f]
- Updated dependencies [cffb867]
- Updated dependencies [9a55f65]
- Updated dependencies [2da1a4b]
- Updated dependencies [d43672a]
- Updated dependencies [feb5543]
- Updated dependencies [d464f91]
- Updated dependencies [133727f]
- Updated dependencies [a56ca80]
- Updated dependencies [3872fb2]
- Updated dependencies [6186141]
- Updated dependencies [fe9ad4f]
- Updated dependencies [a2764b2]
- Updated dependencies [1f0842e]
- Updated dependencies [3a87631]
- Updated dependencies [d3d0649]
- Updated dependencies [26ed357]
- Updated dependencies [ecc8972]
- Updated dependencies [55de21e]
- Updated dependencies [c2970a6]
- Updated dependencies [beec654]
- Updated dependencies [4f255d8]
- Updated dependencies [40d09d1]
- Updated dependencies [a21fdff]
  - @provino/types@0.1.0

## 0.1.0-rc.17

### Patch Changes

- cb4e5c6: Native and Vitest-dialect projects accept jsdom 26 to 31 (the `jsdom` peer range is now `>=26 <32`). jsdom 31 needs Node 22.22.2, 24.15 or later, which is jsdom's own requirement. Under jsdom 31, `new DOMRect(0, 0, 1, 1).toJSON()` and `performance.toJSON()` are built in the window's realm, so they were no `Object` in a test and failed `toStrictEqual` against a literal; the environment now copies a `toJSON()` result into an `Object` of the test's realm, as in Jest. A Vitest-dialect project is unchanged.
- @provino/types@0.1.0-rc.17

## 0.1.0-rc.16

### Patch Changes

- 519a96a: A jsdom node is an instance of the test's own `Object`, and a `DOMException` of its `Error`, as in Jest: `document.createElement('div') instanceof Object` is true under `provino jest` and in a native project. jsdom roots `EventTarget.prototype` and `DOMException.prototype` in the window's own built-ins, which the test, running in the worker's realm, doesn't share; the environment now roots them in the worker's after it puts the window on the global. The `orchestrator` policy slice gains `windowIntrinsics` (`'worker' | 'window'`: neutral and Jest `worker`, Vitest `window`), and `EnvironmentSetupContext` gains `windowIntrinsics`, which `jsdomEnvironment` and the Jest environment adapter read. Code jsdom runs inside the window (a `<script>`) now sees those nodes outside its own `Object`.
- Updated dependencies [7a650ed]
- Updated dependencies [519a96a]
- Updated dependencies [feb5543]
- Updated dependencies [40d09d1]
  - @provino/types@0.1.0-rc.16

## 0.1.0-rc.15

### Patch Changes

- Updated dependencies [a0569b8]
- Updated dependencies [d43672a]
- Updated dependencies [beec654]
  - @provino/types@0.1.0-rc.15

## 0.1.0-rc.14

### Patch Changes

- @provino/types@0.1.0-rc.14

## 0.1.0-rc.13

### Patch Changes

- Updated dependencies [ad3db57]
  - @provino/types@0.1.0-rc.13

## 0.1.0-rc.12

### Patch Changes

- Updated dependencies [22f6272]
  - @provino/types@0.1.0-rc.12

## 0.1.0-rc.11

### Patch Changes

- Updated dependencies [514f338]
- Updated dependencies [bb82b45]
- Updated dependencies [8660a21]
- Updated dependencies [cfb5974]
  - @provino/types@0.1.0-rc.11

## 0.1.0-rc.10

### Patch Changes

- Updated dependencies [43cab28]
- Updated dependencies [921fde7]
  - @provino/types@0.1.0-rc.10

## 0.1.0-rc.9

### Patch Changes

- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
  - @provino/types@0.1.0-rc.9

## 0.1.0-rc.8

### Patch Changes

- Updated dependencies [4534450]
  - @provino/types@0.1.0-rc.8

## 0.1.0-rc.7

### Patch Changes

- Updated dependencies [28c95d9]
- Updated dependencies [5a4dce2]
- Updated dependencies [9f7b73d]
- Updated dependencies [7daea04]
- Updated dependencies [c730222]
- Updated dependencies [ba5e5f7]
- Updated dependencies [ecc8972]
- Updated dependencies [55de21e]
- Updated dependencies [c2970a6]
  - @provino/types@0.1.0-rc.7

## 0.1.0-rc.6

### Patch Changes

- @provino/types@0.1.0-rc.6

## 0.1.0-rc.5

### Patch Changes

- @provino/types@0.1.0-rc.5

## 0.1.0-rc.4

### Patch Changes

- @provino/types@0.1.0-rc.4

## 0.1.0-rc.3

### Patch Changes

- @provino/types@0.1.0-rc.3

## 0.1.0-rc.2

### Patch Changes

- Updated dependencies [d015c8e]
  - @provino/types@0.1.0-rc.2

## 0.1.0-rc.1

### Patch Changes

- @provino/types@0.1.0-rc.1

## 0.1.0-rc.0

### Patch Changes

- Updated dependencies [063753f]
- Updated dependencies [dbe800f]
- Updated dependencies [e79a080]
- Updated dependencies [f6e0ab6]
- Updated dependencies [73dbb1b]
- Updated dependencies [983f094]
- Updated dependencies [0b12a9f]
- Updated dependencies [7c3711a]
- Updated dependencies [4feaef4]
- Updated dependencies [a9571da]
- Updated dependencies [26ed357]
- Updated dependencies [26ed357]
- Updated dependencies [ddb10bf]
- Updated dependencies [646c3e3]
- Updated dependencies [646c3e3]
- Updated dependencies [475232b]
- Updated dependencies [5ec4d3b]
- Updated dependencies [209f097]
- Updated dependencies [3872fb2]
- Updated dependencies [14850e9]
- Updated dependencies [c5230cd]
- Updated dependencies [493ebff]
- Updated dependencies [929e910]
- Updated dependencies [09fc2b2]
- Updated dependencies [a43cb01]
- Updated dependencies [f7a629d]
- Updated dependencies [f7a629d]
- Updated dependencies [a602762]
- Updated dependencies [dd8b08f]
- Updated dependencies [cffb867]
- Updated dependencies [9a55f65]
- Updated dependencies [2da1a4b]
- Updated dependencies [d464f91]
- Updated dependencies [133727f]
- Updated dependencies [a56ca80]
- Updated dependencies [3872fb2]
- Updated dependencies [6186141]
- Updated dependencies [fe9ad4f]
- Updated dependencies [a2764b2]
- Updated dependencies [1f0842e]
- Updated dependencies [3a87631]
- Updated dependencies [d3d0649]
- Updated dependencies [26ed357]
- Updated dependencies [4f255d8]
- Updated dependencies [a21fdff]
  - @provino/types@0.1.0-rc.0
