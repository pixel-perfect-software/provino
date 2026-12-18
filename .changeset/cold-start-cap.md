---
'provino': patch
'@provino/orchestrator': patch
---

A run with no history now starts as many workers as it has files, up to the worker cap, leaving a worker for each other worker key that has files waiting, where it started two and grew from there. A watch session's runs keep the start of two.
