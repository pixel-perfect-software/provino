---
'provino': patch
'@provino/orchestrator': patch
---

A run with no history now starts as many workers as it has files, up to the worker cap, where it started two and grew from there.
