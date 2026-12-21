---
"@provino/dialect-jest": patch
---

At the realm tier `expect.stringMatching` now keeps its sample as the test file's own `RegExp`, so a diff that copies the matcher no longer fails with `Method RegExp.prototype.exec called on incompatible receiver`.
