---
"provino": patch
---

A test or hook that a project's helper registers while a test runs, by pointing the runner state its environment keeps (`handleTestEvent`'s `state`) at a describe block that is running (the test's own, or one it is inside), now joins that block, as in Jest: the new tests run after the block's other children, an added `beforeEach` or `afterEach` reaches the tests after it, and an added `beforeAll` or `afterAll` never runs. A joined `.only` test skips the tests still to run that have no mode of their own, as Jest's focus does.
