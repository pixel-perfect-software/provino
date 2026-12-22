# @provino/env-happy-dom

## 1.0.0-rc.1

### Patch Changes

- Updated dependencies [665f4e8]
  - @provino/types@1.0.0-rc.1
  - @provino/env-shared@1.0.0-rc.1

## 1.0.0-rc.0

### Minor Changes

- f5fc4a1: A project with no dialect can set `environment: 'happy-dom'`. The new `@provino/env-happy-dom` gives each file a fresh `GlobalWindow`, puts it on the worker's global and removes it exactly afterwards (`abort()` then `close()` at teardown), and `provino/environment` exports `happyDomEnvironment`. `happy-dom` (`>=21 <22`) is an optional peer dependency; jsdom stays the default. happy-dom already has `matchMedia`, `ResizeObserver`, `scrollIntoView`, `animate` and client rects, so no stand-ins are installed.

### Patch Changes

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
- Updated dependencies [45149ce]
- Updated dependencies [dda2d14]
- Updated dependencies [60ccaed]
- Updated dependencies [84a4a4a]
- Updated dependencies [b34eee9]
- Updated dependencies [c334a43]
- Updated dependencies [f482712]
- Updated dependencies [fd02c36]
- Updated dependencies [1ed4b05]
- Updated dependencies [d642848]
- Updated dependencies [b37885d]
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
  - @provino/env-shared@1.0.0-rc.0

## 1.0.0-rc.18

### Minor Changes

- f5fc4a1: A project with no dialect can set `environment: 'happy-dom'`. The new `@provino/env-happy-dom` gives each file a fresh `GlobalWindow`, puts it on the worker's global and removes it exactly afterwards (`abort()` then `close()` at teardown), and `provino/environment` exports `happyDomEnvironment`. `happy-dom` (`>=21 <22`) is an optional peer dependency; jsdom stays the default. happy-dom already has `matchMedia`, `ResizeObserver`, `scrollIntoView`, `animate` and client rects, so no stand-ins are installed.

### Patch Changes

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
- Updated dependencies [45149ce]
- Updated dependencies [dda2d14]
- Updated dependencies [60ccaed]
- Updated dependencies [84a4a4a]
- Updated dependencies [b34eee9]
- Updated dependencies [c334a43]
- Updated dependencies [f482712]
- Updated dependencies [fd02c36]
- Updated dependencies [1ed4b05]
- Updated dependencies [d642848]
- Updated dependencies [b37885d]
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
  - @provino/types@1.0.0-rc.18
  - @provino/env-shared@1.0.0-rc.18
