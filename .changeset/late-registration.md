---
"@provino/dialect-jest": patch
"provino": patch
---

A test or hook that a project's helper registers while another test runs, by pointing the runner state its environment keeps (`handleTestEvent`'s `state`) at a describe block that has not started, now joins that block and runs there, as in Jest; and a key an environment's `handleTestEvent` adds to its global reaches the test's global.
