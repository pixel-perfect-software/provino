---
"provino": patch
"@provino/dialect-jest": patch
---

`provino jest`: a failed `toMatchSnapshot` prints the diff header with its change counts (`- Snapshot  - 1` / `+ Received  + 2`), and a multi-line string snapshot is diffed as lines, as Jest prints it.
