// The isolation tier of Provino's own DOM environments, for a dialect whose default tier is
// another (D207, D283). Not part of `neutralPolicy`, whose `byEnvironment` is empty.

/**
 * `isolationDefault.byEnvironment` for Provino's own `jsdom` and `happy-dom`: `registry`. Both
 * set up on the worker's own global and run in the worker's realm only, so a dialect that runs
 * files at another tier by default keeps them at `registry`.
 * @public
 */
export const DOM_ENVIRONMENTS_AT_REGISTRY: {
  readonly jsdom: 'registry'
  readonly 'happy-dom': 'registry'
} = { jsdom: 'registry', 'happy-dom': 'registry' }
