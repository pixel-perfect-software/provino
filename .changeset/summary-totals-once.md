---
"provino": patch
---

The totals print once when `summary` is named beside `default`, `verbose`, `dot` or `agent` under `provino run` and in `run()`'s `reporters`: the text reporter leaves its own off and `summary` prints them last, after the failures, in whichever order they are named, as under `provino jest`.
