// Counts the calls of its default export.
export default function count() {
  globalThis.countCalls = (globalThis.countCalls ?? 0) + 1
}
