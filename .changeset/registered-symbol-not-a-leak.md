---
"provino": patch
---

signal-exit's shared emitter, a `Symbol.for('signal-exit emitter')` key on the global that cannot be deleted, no longer makes the worker print "left 1 global behind" and get replaced. Every copy of the package in the process shares that key, so the global restore leaves it alone, as it does graceful-fs's and undici's. Any other non-configurable key is still reported.
