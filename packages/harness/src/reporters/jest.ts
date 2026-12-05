// Jest's sidecar reporter (Track 12 T12.4). Loaded by absolute path (`--reporters=<path>`), so it
// imports Node builtins and harness files that do the same, never a package: see
// `internal/sidecar-format.ts`.
import type { Test, TestResult } from '@jest/test-result'
import {
  openSidecar,
  type SidecarEntry,
  type SidecarOptions,
  type SidecarProjectMark,
  streamOfLevel,
} from '../internal/sidecar-format.ts'

/**
 * Writes the console output Jest buffered for each test file to the sidecar file, one entry per
 * console call, with its level and its stream. Jest attributes console output to a file only, so
 * no entry names a test. Each result also writes a project mark (which project ran that instance of
 * the file), so the converter can pair the instances of a file several projects match. Jest drops `testResult.console` once the reporters have seen it, so a
 * reporter is the only place it can be read. Nothing is written under `--silent` (Jest buffers
 * nothing then), so a run needs `--silent=false`.
 * @public
 */
export default class JestSidecarReporter {
  readonly #write: (entries: readonly (SidecarEntry | SidecarProjectMark)[]) => void

  /** Jest passes its global config, then the reporter's options. */
  constructor(_globalConfig?: unknown, options?: SidecarOptions) {
    this.#write = openSidecar(options)
  }

  onTestResult(test: Test, result: TestResult): void {
    // One write per test file, whatever it printed. The project mark comes first and is written
    // for every result, so a file that several projects run has one mark per instance.
    const config = test.context?.config
    const mark: SidecarProjectMark[] =
      config === undefined
        ? []
        : [
            {
              file: result.testFilePath,
              project: {
                name: config.displayName?.name ?? '',
                rootDir: config.rootDir,
                id: config.id,
              },
            },
          ]
    this.#write([
      ...mark,
      ...(result.console ?? []).map((entry) => ({
        file: result.testFilePath,
        stream: streamOfLevel(entry.type),
        level: entry.type,
        text: String(entry.message),
      })),
    ])
  }

  /** Jest asks every reporter for a failure that should fail the run; writing never fails one. */
  getLastError(): undefined {
    return undefined
  }
}
