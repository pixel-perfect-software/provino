---
"@provino/dialect-jest": patch
"provino": patch
---

A test or hook that a project's helper registers while another test runs, by pointing the runner state its environment keeps (`handleTestEvent`'s `state`) at a describe block that has not started, now joins that block and runs there, as in Jest; and a key an environment's `handleTestEvent` adds to its global reaches the test's global. Such a key follows the environment's global: a value the handler changes later (at every test, say) is the one the test reads, and a key it deletes is gone.

Reporters get a new `tasks:added` event, which names the tests added to a file while it runs. Its third argument is the parents the new tests went under, each with its `children` ending with the new ids: a reporter that keeps the tree adds `event.tasks` and replaces each parent. A blob report is now format 2: `--merge-reports` refuses a format-1 blob from an earlier version with an error that names its format.
