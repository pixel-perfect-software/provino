---
'provino': patch
'@provino/dialect-jest': patch
---

Under `provino jest`, a `moduleNameMapper` rule now reaches the requires of packages in `node_modules`, as in Jest. A package that requires a mapped name (a React mapped to another installed copy, say) gets the mapped copy from the first test file on, instead of the hoisted one Node would find, so it no longer mixes two copies of the module. A rule that maps a name to the file Node would load anyway changes nothing.
