// The resolution conditions the loader and the graph resolve with: one default in one place.
// Node's own, in this process, are `nativeConditions` in `@provino/policy`.

/** `conditions` when the caller gave some, else Node's (`['node']`). */
export function conditionsOf(options: {
  readonly conditions?: readonly string[] | undefined
}): readonly string[] {
  return options.conditions ?? ['node']
}
