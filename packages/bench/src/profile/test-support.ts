import { type CpuFrame, type CpuProfile, parseCpuProfile } from './cpuprofile.ts'

/**
 * A call frame at line 0, column 0. A `path` that starts with `/` becomes a `file:` URL; anything
 * else (`node:internal/vm`, a `file:` URL, empty for V8's own frames) is the URL as given.
 * @internal
 */
export function cpuFrame(functionName: string, path = ''): CpuFrame {
  return {
    functionName,
    url: path.startsWith('/') ? `file://${path}` : path,
    lineNumber: 0,
    columnNumber: 0,
  }
}

/**
 * A frame as a chain's step: its function and its file, relative to `/repo` (empty for V8's own).
 * @internal
 */
export type Spec = readonly [fn: string, file: string]

/**
 * A profile built from one chain of frames per path (outermost first); `samples` are
 * `[path index, delta in microseconds]`. Node ids count up from 2, under a `(root)` of 1.
 * @internal
 */
export function fakeProfile(options: FakeProfileOptions): CpuProfile {
  return parseCpuProfile(fakeProfileText(options), options.source)
}

/**
 * What `fakeProfile` and `fakeProfileText` take; `root` is the directory a frame's file is
 * relative to (default `/repo`).
 * @internal
 */
export interface FakeProfileOptions {
  readonly source: string
  readonly start: number
  readonly end: number
  readonly paths: readonly (readonly Spec[])[]
  readonly samples: readonly (readonly [number, number])[]
  readonly root?: string
}

/**
 * `fakeProfile`'s profile as the `.cpuprofile` text V8 writes.
 * @internal
 */
export function fakeProfileText(options: FakeProfileOptions): string {
  const root = options.root ?? '/repo'
  const nodes: unknown[] = [{ id: 1, callFrame: cpuFrame('(root)'), children: [] as number[] }]
  const leaves: number[] = []
  let id = 1
  for (const path of options.paths) {
    let parent = 1
    for (const [fn, file] of path) {
      id++
      nodes.push({
        id,
        callFrame: cpuFrame(fn, file === '' ? '' : `${root}/${file}`),
        children: [],
      })
      const owner = nodes.find((node) => (node as { id: number }).id === parent) as {
        children: number[]
      }
      owner.children.push(id)
      parent = id
    }
    leaves.push(parent)
  }
  return JSON.stringify({
    nodes,
    startTime: options.start,
    endTime: options.end,
    samples: options.samples.map(([path]) => leaves[path]),
    timeDeltas: options.samples.map(([, delta]) => delta),
  })
}
