---
'provino': patch
'@provino/dialect-jest': patch
---

Under `provino jest`, `test`, `it` and `describe` have the members Jest's have and no others: `only`, `skip`, `todo`, `concurrent`, `failing` and `each` in the combinations Jest defines. Before, they also had `fails`, `skipIf`, `runIf` and `for`, and each modifier gave the whole API again (`test.only.only.only…`), so a package that walks the members (a property-testing helper, say) never stopped and overflowed the stack.

A bad argument to `test`, `describe`, `test.todo` or a hook now throws Jest's own error, and does so inside a running test too: a hook given something other than a function, a test or describe with no function or a non-function body, a name that isn't a string, number or named function, and a todo given more than a description. Before, inside a running test a test or describe call failed the test with "cannot be called inside a running test" before its arguments were checked, and the messages were worded differently.
