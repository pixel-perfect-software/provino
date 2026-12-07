// `core.collect.messages` for Jest: the words jest-circus 30.5.2 throws for a bad argument of `test`,
// `describe` or a hook (`packages/jest-circus/src/index.ts`), and jest-util 30.5.1's for a name
// that isn't one (`convertDescriptorToString.ts`). Recorded: `facade/test-api-shape`, at
// collection and inside a running test. The line after each text is where it is upstream.
import type { FormatCollectError } from '@provino/types'

/**
 * Words an argument error as Jest does.
 * @public
 */
export const formatCollectError: FormatCollectError = ({ kind, subject, received }) => {
  switch (kind) {
    case 'missing-fn':
      // index.ts L55-L56 (describe), L205-L206 (test)
      return subject === 'test'
        ? 'Missing second argument. It must be a callback function. Perhaps you want to use `test.todo` for a test placeholder.'
        : 'Missing second argument. It must be a callback function.'
    case 'invalid-fn':
      // index.ts L102-L103 (a hook), L60 (describe), L211 (test)
      return subject === 'hook'
        ? 'Invalid first argument. It must be a callback function.'
        : `Invalid second argument, ${String(received)}. It must be a callback function.`
    case 'invalid-name':
      // convertDescriptorToString.ts L28-L30
      return `Invalid first argument, ${String(received)}. It must be a named class, named function, number, or string.`
    case 'todo-arguments':
      // index.ts L173-L176
      return 'Todo must be called with only a description.'
  }
}
