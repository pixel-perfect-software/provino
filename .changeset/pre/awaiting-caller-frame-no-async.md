---
"provino": patch
---

Under `provino jest`, an awaiting caller's stack frame reads as it does under Jest (`at outer (file.ts:7:3)`, and a bare `at file.ts:13:11` for an anonymous function) instead of `at async outer (…)`. A console entry's trace for such a frame no longer prints `../../async /path`.
