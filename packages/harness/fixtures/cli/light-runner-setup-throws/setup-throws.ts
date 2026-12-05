// Throws on the first call of its default export only, so a later file's setup goes through.
export default function throwsOnce() {
  globalThis.throwCalls = (globalThis.throwCalls ?? 0) + 1
  if (globalThis.throwCalls === 1) throw new Error('The setup failed on its first call')
}
