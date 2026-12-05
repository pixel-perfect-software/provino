---
"provino": patch
"@provino/dialect-jest": patch
"@provino/snapshot": patch
"@provino/policy": patch
"@provino/types": patch
---

`provino jest` runs a project written for Jest 29 without edits: the matcher aliases Jest 30 removed (`toThrowError`, `toBeCalled`, `toBeCalledTimes`, `toBeCalledWith`, `lastCalledWith`, `nthCalledWith`, `toReturn`, `toReturnTimes`, `toReturnWith`, `lastReturnedWith`, `nthReturnedWith`) work as in Jest 29, with `.not`, `.resolves` and `.rejects`, and a snapshot file whose header has Jest 29's guide link (`https://goo.gl/fbAQLP`) is read instead of failing as outdated. A run that writes the file, or `-u`, writes the current header. Jest 30 itself refuses both.
