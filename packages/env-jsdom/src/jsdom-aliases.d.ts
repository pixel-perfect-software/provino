// The two ends of the peer range other than the catalog's own `jsdom`, installed under an alias
// for the tests across the range (window.test.ts, window-roots.test.ts, window-to-json.test.ts).
declare module 'jsdom-26' {
  export * from 'jsdom'
}
declare module 'jsdom-31' {
  export * from 'jsdom'
}
