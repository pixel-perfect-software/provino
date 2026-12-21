---
'provino': patch
'@provino/dialect-jest': patch
---

Under `provino jest`, each test and hook function is called synchronously inside a `new Promise` executor, as Jest calls it, so a stack the function captures has a `new Promise (<anonymous>)` frame below it, and a generator test's first step has a second one. A test that keeps only its own frames and frames with no file (a project's own stack filter, say) now sees the same frames as under Jest. How a call settles is unchanged. The `new Promise (<anonymous>)` and `Generator.next (<anonymous>)` frames stay out of the stacks `--detectOpenHandles` prints and out of the frames a failure shows, as Jest leaves them out.
