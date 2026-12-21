---
"provino": patch
---

The temp-dir package's resolved directory, a `Symbol.for('__RESOLVED_TEMP_DIRECTORY__')` key on the global that cannot be deleted, no longer makes the worker print "left 1 global behind" and get replaced. It holds the one temp directory of the process, so the global restore leaves it alone, as it does signal-exit's emitter. Any other non-configurable key is still reported.
