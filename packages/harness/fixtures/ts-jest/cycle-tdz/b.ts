// Reads a.ts through a computed require, so the cycle exists at run time and not in the import graph.
const partial = require(['./', 'a'].join('')) as { value?: string }

export const snapshot: string = typeof partial.value
