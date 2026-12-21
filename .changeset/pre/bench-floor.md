---
"@provino/types": patch
---

A benchmark record can carry each corpus suite's floor, the wait in its tests that no runner can shorten: `BenchRecord.floors`, a list of `BenchFloor` with one `BenchFloorReading` per runner. The field is optional and `schemaVersion` stays 1, so a record without it reads as before.
