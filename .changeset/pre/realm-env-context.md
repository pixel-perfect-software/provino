---
"provino": patch
"@provino/dialect-jest": patch
---

The node environment and the Jest environment adapter can now build a vm context of their own per file (the `context` realm), as jest-environment-node does. Nothing selects it yet: the Jest dialect's default tier is unchanged.
