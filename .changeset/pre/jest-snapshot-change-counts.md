---
"provino": patch
"@provino/dialect-jest": patch
---

`provino jest`: a failed `toMatchSnapshot` prints the diff header with its change counts (`- Snapshot  - 1` / `+ Received  + 2`), and a multi-line string snapshot is diffed as lines, as Jest prints it. An object whose nesting changed is compared without indentation, an unchanged empty first or last line shows `↵`, and a date, function, regexp, Error or asymmetric matcher prints `Snapshot:` and `Received:` as two labelled lines.
