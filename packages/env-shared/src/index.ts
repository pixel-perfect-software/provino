// @provino/env-shared: what the DOM environments share (T8.2).
export { callerFileName } from './caller.ts'
export type { Populated, PopulateOptions } from './populate.ts'
export { populateGlobal } from './populate.ts'
export { createFileProcess } from './process.ts'
export {
  linkWindowIdentity,
  linkWindowImpl,
  linkWindowRoots,
  linkWindowToJSON,
} from './realm-bridge.ts'
export type { PropertySnapshot } from './restore.ts'
export { leakReport, snapshotProperties } from './restore.ts'
export { KEYS as WINDOW_KEYS } from './vendor/vitest/jsdom-keys.ts'
