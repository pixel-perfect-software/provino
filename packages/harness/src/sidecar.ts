import { fileURLToPath } from 'node:url'
import { HarnessError } from './errors.ts'
import type { FixtureRunner } from './fixture.ts'
import { isRecord } from './internal/guards.ts'
import {
  SIDECAR_ENV,
  type SidecarEntry,
  type SidecarProjectMark,
} from './internal/sidecar-format.ts'

export type {
  SidecarEntry,
  SidecarOptions,
  SidecarProjectMark,
} from './internal/sidecar-format.ts'
export { SIDECAR_ENV }

const REPORTER_FILES: Readonly<Record<FixtureRunner, string>> = {
  jest: './reporters/jest.ts',
  vitest: './reporters/vitest.ts',
}

/**
 * The absolute path of a runner's sidecar reporter (`@provino/harness/reporters/jest` or
 * `/vitest`), for `--reporters=<path>` (Jest) or `--reporter=<path>` (Vitest), or a config's
 * reporter list. The reporters import Node builtins only, so they load from any repository's
 * config by path, with no `--conditions` flag and no `node_modules` link to this package. Each
 * writes the file named in `PROVINO_SIDECAR_OUT`.
 * @public
 */
export function sidecarReporterPath(runner: FixtureRunner): string {
  return fileURLToPath(new URL(REPORTER_FILES[runner], import.meta.url))
}

function invalid(source: string, line: number, what: string): HarnessError {
  return new HarnessError('HARNESS_SIDECAR_INVALID', `${source}:${line}: ${what}`, {
    path: source,
  })
}

function entryOf(value: unknown, source: string, line: number): SidecarEntry {
  if (!isRecord(value)) throw invalid(source, line, 'an entry must be a JSON object')
  const { file, test, stream, level, text } = value
  if (stream !== 'stdout' && stream !== 'stderr') {
    throw invalid(source, line, '"stream" must be "stdout" or "stderr"')
  }
  if (typeof text !== 'string') throw invalid(source, line, '"text" must be a string')
  if (file !== undefined && typeof file !== 'string') {
    throw invalid(source, line, '"file" must be a string')
  }
  if (level !== undefined && typeof level !== 'string') {
    throw invalid(source, line, '"level" must be a string')
  }
  let identity: SidecarEntry['test']
  if (test !== undefined) {
    const path = isRecord(test) ? test.path : undefined
    const dupIndex = isRecord(test) ? test.dupIndex : undefined
    if (
      !Array.isArray(path) ||
      !path.every((part): part is string => typeof part === 'string') ||
      typeof dupIndex !== 'number' ||
      !Number.isInteger(dupIndex) ||
      dupIndex < 0
    ) {
      throw invalid(source, line, '"test" must be { path: string[], dupIndex: whole number }')
    }
    identity = { path, dupIndex }
  }
  return {
    ...(file === undefined ? {} : { file }),
    ...(identity === undefined ? {} : { test: identity }),
    stream,
    ...(level === undefined ? {} : { level }),
    text,
  }
}

function markOf(value: unknown, source: string, line: number): SidecarProjectMark {
  const { file, project } = value as { file?: unknown; project?: unknown }
  const name = isRecord(project) ? project.name : undefined
  const rootDir = isRecord(project) ? project.rootDir : undefined
  const id = isRecord(project) ? project.id : undefined
  if (
    typeof file !== 'string' ||
    typeof name !== 'string' ||
    typeof rootDir !== 'string' ||
    typeof id !== 'string'
  ) {
    throw invalid(source, line, 'a project mark must be { file, project: { name, rootDir, id } }')
  }
  return { file, project: { name, rootDir, id } }
}

/** Each non-blank line as parsed JSON with its 1-based line number. */
function jsonLines(text: string, source: string): { value: unknown; line: number }[] {
  const lines: { value: unknown; line: number }[] = []
  text.split('\n').forEach((raw, index) => {
    if (raw.trim() === '') return
    try {
      lines.push({ value: JSON.parse(raw), line: index + 1 })
    } catch (cause) {
      throw new HarnessError('HARNESS_SIDECAR_INVALID', `${source}:${index + 1}: not JSON`, {
        path: source,
        cause,
      })
    }
  })
  return lines
}

const isMark = (value: unknown): boolean => isRecord(value) && 'project' in value

/**
 * Reads a sidecar file (one JSON entry per line, as the sidecar reporters write it). A blank line
 * is skipped, and so is a project mark (`parseSidecarProjects` reads those); anything else that is
 * not an entry is `HARNESS_SIDECAR_INVALID`, naming the line.
 * @public
 */
export function parseSidecar(text: string, source: string = 'sidecar'): SidecarEntry[] {
  return jsonLines(text, source)
    .filter(({ value }) => !isMark(value))
    .map(({ value, line }) => entryOf(value, source, line))
}

/**
 * The project marks in a sidecar file, in the order Jest reported the results. Empty for a
 * sidecar written without them (an earlier run, or Vitest's).
 * @public
 */
export function parseSidecarProjects(
  text: string,
  source: string = 'sidecar',
): SidecarProjectMark[] {
  return jsonLines(text, source)
    .filter(({ value }) => isMark(value))
    .map(({ value, line }) => markOf(value, source, line))
}
