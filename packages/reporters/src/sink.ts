/**
 * Where text goes: `process.stdout`, a test's buffer. A `write` that returns a promise is
 * awaited, so output stays in order for a sink that is asynchronous.
 * @public
 */
export interface TextSink {
  /** Writes a chunk of text. A returned promise is awaited. */
  write(chunk: string): unknown
}
