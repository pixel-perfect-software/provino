---
"provino": patch
---

A package that defines a registered `Symbol.for` key on the global that cannot be deleted (signal-exit's shared emitter) no longer makes the worker print "left 1 global behind" and get replaced. Such a key is shared by every copy of the package in the process, so the global restore leaves it alone. A non-configurable string key or an unregistered symbol is still reported.
