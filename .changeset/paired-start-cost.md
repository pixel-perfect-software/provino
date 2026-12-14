---
"provino": patch
---

The pool learns what starting a worker really costs on this machine, and no longer counts a long test file's own work as start cost. A worker's cold start is now measured only by comparing a worker's first file with that same file's earlier time on a warm worker, and each file's warm time is kept in the results cache beside its latest time. Files are ordered and planned by their warm time, a file that was only slow because it ran first gets a fair place, and a worker is added when every busy worker is predicted to stay busy for longer than starting another would take. A run whose cache was written by an earlier version starts once without its recorded start costs, as on a new machine. An inline (in-band) run, and a run with a custom file order, keep today's order and plan; an inline run, a run that collects coverage and a file that skips a test record no warm time and teach no cold start.
