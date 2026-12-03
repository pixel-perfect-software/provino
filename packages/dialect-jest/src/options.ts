// What a user writes for the Jest dialect: its options type, and the registration that makes
// `dialect: 'jest'` a valid config. The root entry holds only this (D234); the dialect's values are
// `./internal/dialect`'s, a protocol between `provino` and this add-on of the same version.
// T11.x, B14: Jest's own options arrive with the config reader.
/**
 * What a project config may put under `jest`: nothing yet, so only an empty object. Jest's own
 * options arrive with the config reader.
 * @public
 */
export type JestDialectOptions = Record<string, never>

// Registers the dialect's name: with this package imported, `{ dialect: 'jest' }` is a valid
// `ProjectConfig`, and `jest` is a config key of its own type. Declaration merging is program-wide,
// so a program that imports the package (or only its types) sees it.
declare module '@provino/types' {
  interface DialectRegistry {
    jest: JestDialectOptions
  }
}
