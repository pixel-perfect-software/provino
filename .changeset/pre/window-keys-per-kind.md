---
"provino": patch
---

A jsdom or happy-dom environment now works out which keys of its window to copy onto the global once per kind of window in a worker, instead of for every file. A window whose own names differ from the one a list was made for gets its own list, so what a file sees is unchanged.
