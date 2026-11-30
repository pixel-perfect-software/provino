import { BenchError } from '../errors.ts'

/**
 * One call frame of a V8 CPU profile.
 * @public
 */
export interface CpuFrame {
  readonly functionName: string
  /** A `file:` URL, a `node:` URL, or empty (V8's own nodes and native functions). */
  readonly url: string
  readonly lineNumber: number
  readonly columnNumber: number
}

/**
 * One node of a profile's call tree.
 * @public
 */
export interface CpuNode {
  readonly id: number
  readonly frame: CpuFrame
  /** `undefined` for the root. */
  readonly parent: number | undefined
}

/**
 * A V8 `.cpuprofile` (what `node --cpu-prof` writes), checked once at the boundary. Times are
 * V8's own, in microseconds.
 * @public
 */
export interface CpuProfile {
  /** The file it came from, for messages. */
  readonly source: string
  readonly startTime: number
  readonly endTime: number
  readonly nodes: ReadonlyMap<number, CpuNode>
  /** The node each sample was taken in, in time order. */
  readonly samples: readonly number[]
  /** `timeDeltas[i]` is the time from sample `i - 1` (or `startTime`) to sample `i`. */
  readonly timeDeltas: readonly number[]
}

function invalid(source: string, why: string, cause?: unknown): BenchError {
  return new BenchError('BENCH_PROFILE_INVALID', `${source} is not a V8 CPU profile: ${why}`, {
    cause,
  })
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function numbers(source: string, value: unknown, name: string): readonly number[] {
  if (!Array.isArray(value) || !value.every(finite)) {
    throw invalid(source, `${name} is not an array of numbers`)
  }
  return value
}

function frameOf(source: string, value: unknown, id: number): CpuFrame {
  if (!isRecord(value) || typeof value.functionName !== 'string' || typeof value.url !== 'string') {
    throw invalid(source, `node ${id} has no callFrame with a functionName and a url`)
  }
  const { lineNumber = 0, columnNumber = 0 } = value
  if (!finite(lineNumber) || !finite(columnNumber)) {
    throw invalid(source, `node ${id}'s callFrame has a line or column that is not a number`)
  }
  return { functionName: value.functionName, url: value.url, lineNumber, columnNumber }
}

/**
 * Parses a `.cpuprofile`'s text. `source` names the file in the error. Throws
 * `BENCH_PROFILE_INVALID` for text that is not JSON, a profile with a node whose call frame is
 * malformed, a child that is missing or has two parents, a sample in a node that doesn't exist,
 * or a `timeDeltas` that doesn't match `samples`.
 * @public
 */
export function parseCpuProfile(text: string, source: string): CpuProfile {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (cause) {
    throw invalid(source, 'it is not JSON', cause)
  }
  if (!isRecord(raw)) throw invalid(source, 'the top level is not an object')
  const { startTime, endTime } = raw
  if (!finite(startTime) || !finite(endTime) || endTime < startTime) {
    throw invalid(
      source,
      'startTime and endTime must be numbers, with endTime not before startTime',
    )
  }
  if (!Array.isArray(raw.nodes) || raw.nodes.length === 0) throw invalid(source, 'it has no nodes')
  const frames = new Map<number, CpuFrame>()
  const children = new Map<number, readonly number[]>()
  for (const node of raw.nodes as readonly unknown[]) {
    if (!isRecord(node) || !finite(node.id)) throw invalid(source, 'a node has no numeric id')
    if (frames.has(node.id)) throw invalid(source, `node ${node.id} appears twice`)
    frames.set(node.id, frameOf(source, node.callFrame, node.id))
    children.set(
      node.id,
      node.children === undefined ? [] : numbers(source, node.children, 'children'),
    )
  }
  const parents = new Map<number, number>()
  for (const [id, list] of children) {
    for (const child of list) {
      if (!frames.has(child))
        throw invalid(source, `node ${id} names a child ${child} that is missing`)
      if (parents.has(child)) throw invalid(source, `node ${child} has two parents`)
      parents.set(child, id)
    }
  }
  const nodes = new Map<number, CpuNode>()
  for (const [id, frame] of frames) nodes.set(id, { id, frame, parent: parents.get(id) })
  const samples = numbers(source, raw.samples, 'samples')
  const timeDeltas = numbers(source, raw.timeDeltas, 'timeDeltas')
  if (samples.length !== timeDeltas.length) {
    throw invalid(source, `it has ${samples.length} samples and ${timeDeltas.length} timeDeltas`)
  }
  for (const id of samples) {
    if (!nodes.has(id)) throw invalid(source, `a sample is in node ${id}, which does not exist`)
  }
  return { source, startTime, endTime, nodes, samples, timeDeltas }
}

/**
 * The frames of node `id`'s stack, innermost first, ending at the root.
 * @public
 */
export function stackOfNode(profile: CpuProfile, id: number): readonly CpuFrame[] {
  const stack: CpuFrame[] = []
  let next: number | undefined = id
  while (next !== undefined) {
    const node: CpuNode | undefined = profile.nodes.get(next)
    if (node === undefined) throw invalid(profile.source, `node ${next} does not exist`)
    stack.push(node.frame)
    next = node.parent
  }
  return stack
}

/**
 * The stack sample `index` was taken in, innermost first.
 * @public
 */
export function stackOf(profile: CpuProfile, index: number): readonly CpuFrame[] {
  const id = profile.samples[index]
  if (id === undefined)
    throw new RangeError(`sample ${index} is outside 0..${profile.samples.length - 1}`)
  return stackOfNode(profile, id)
}

/**
 * When each sample was taken, in V8's microseconds: `startTime` plus the running sum of
 * `timeDeltas`.
 * @public
 */
export function sampleTimes(profile: CpuProfile): Float64Array {
  const times = new Float64Array(profile.samples.length)
  let at = profile.startTime
  for (let index = 0; index < times.length; index++) {
    at += profile.timeDeltas[index] ?? 0
    times[index] = at
  }
  return times
}

/**
 * How long each sample stands for, in microseconds: the time to the next sample (the last one to
 * `endTime`), never negative. They add up to the profile's span.
 * @public
 */
export function sampleDurations(profile: CpuProfile): Float64Array {
  const times = sampleTimes(profile)
  const durations = new Float64Array(times.length)
  for (let index = 0; index < times.length; index++) {
    const next = index + 1 < times.length ? times[index + 1] : profile.endTime
    durations[index] = Math.max(0, (next ?? profile.endTime) - (times[index] ?? 0))
  }
  return durations
}
