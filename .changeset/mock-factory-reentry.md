---
'provino': patch
'@provino/dialect-jest': patch
---

Under `provino jest`, a `jest.mock` factory that asks for its own module (for example through `jest.requireActual` of a module that requires the mocked one) now runs again for the inner request, as in Jest, instead of failing with "The mock factory imports the module it mocks". The inner request gets what the require cycle gives (the actual module's partly loaded exports), the outer factory's value is the one later requires get, and a factory that asks for itself with no end overflows the stack as in Jest. Native projects keep the error.
