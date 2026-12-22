---
'provino': patch
'@provino/loader': patch
'@provino/orchestrator': patch
'@provino/types': patch
---

A test file run by `provino jest` can import the test API from an installed `provino` again (`import { describe, expect, it } from 'provino'`). In 1.0.0-rc.0 it failed with `Must use import to load ES Module`, because each test file's own context refused Provino's package as it refuses any untransformed ES module.
