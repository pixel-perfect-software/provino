import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'provino'
import { DEFAULT_PATHS } from '../suites.ts'
import type { CpuFrame } from './cpuprofile.ts'
import {
  classifySample,
  isFileRun,
  ownedOf,
  type PhaseRoots,
  parseRegions,
  type Region,
  RULE_FUNCTIONS,
} from './phases.ts'
import { cpuFrame } from './test-support.ts'

const SOURCE: PhaseRoots = { kind: 'source', root: '/repo/packages' }
const ROOT = '/repo/packages/provino/dist'
const BUILT: PhaseRoots = { kind: 'built', root: ROOT }
const SELF: PhaseRoots = { kind: 'self', root: '/repo/node_modules/provino-runner/dist' }

const frame = cpuFrame

const src = (file: string, fn: string): CpuFrame => frame(fn, `/repo/packages/${file}`)
const dist = (file: string, fn: string): CpuFrame =>
  frame(fn, `/repo/packages/provino/dist/${file}`)
const user = frame('userFn', '/repo/packages/bench/.suites/app-1/native/tests/app-0000.test.js')
const native = frame('open')
const node = frame('compile', 'node:internal/vm')

// Stacks are innermost first.
const phaseOf = (stack: CpuFrame[], roots: PhaseRoots = SOURCE) =>
  classifySample(stack, roots).phase

test('a source frame is the phase of its package', () => {
  expect(phaseOf([src('transform/src/pipeline.ts', 'transform')])).toBe('transform')
  expect(phaseOf([src('resolver/src/resolver.ts', 'resolve')])).toBe('resolve')
  expect(phaseOf([src('loader/src/loader.ts', 'import')])).toBe('module-load')
  expect(phaseOf([src('env-node/src/environment.ts', 'setup')])).toBe('environment')
  expect(phaseOf([src('env-jsdom/src/window.ts', 'make')])).toBe('environment')
  for (const pkg of ['core', 'expect', 'mock', 'lazy', 'timers', 'snapshot', 'api']) {
    expect(phaseOf([src(`${pkg}/src/index.ts`, 'x')]), pkg).toBe('test-runtime')
  }
  expect(phaseOf([src('rpc/src/rpc.ts', 'send')])).toBe('messaging')
  expect(phaseOf([src('reporters/src/default.ts', 'print')])).toBe('reporting')
  expect(phaseOf([src('config/src/load.ts', 'load')])).toBe('coordinator')
  expect(phaseOf([src('orchestrator/src/run.ts', 'runProject')])).toBe('coordinator')
  expect(phaseOf([src('orchestrator/src/pool.ts', 'next')])).toBe('coordinator')
})

test("files of the orchestrator that are not the coordinator's", () => {
  expect(phaseOf([src('orchestrator/src/worker/runtime/runner.ts', 'importFile')])).toBe(
    'test-runtime',
  )
  expect(phaseOf([src('orchestrator/src/worker/packer.ts', 'pack')])).toBe('messaging')
  expect(phaseOf([src('orchestrator/src/transport/forks.ts', 'send')])).toBe('messaging')
  expect(phaseOf([src('orchestrator/src/dispatch.ts', 'dispatch')])).toBe('reporting')
  expect(
    phaseOf([src('orchestrator/src/worker/internal/runtime/environment.ts', 'prepareEnvironment')]),
  ).toBe('environment')
})

test('the innermost runner frame wins, and what is under it counts to it', () => {
  const loader = src('loader/src/internal/records.ts', 'recordFor')
  const transform = src('transform/src/pipeline.ts', 'transformOxc')
  expect(phaseOf([transform, loader])).toBe('transform')
  expect(phaseOf([native, node, transform, loader])).toBe('transform')
  expect(phaseOf([src('resolver/src/resolver.ts', 'resolve'), transform])).toBe('resolve')
})

test("user code under core's test call is test-bodies, core's own frames are test-runtime", () => {
  const call = src('core/src/executor/user-call.ts', 'provinoUserCall')
  expect(phaseOf([user, call])).toBe('test-bodies')
  expect(phaseOf([native, node, user, call])).toBe('test-bodies')
  expect(phaseOf([call])).toBe('test-runtime')
  // A CPU profile names the frame by its binding, not by USER_CALL_FRAME.
  expect(phaseOf([user, src('core/src/executor/user-call.ts', 'callUser')])).toBe('test-bodies')
  expect(phaseOf([user, src('core/src/executor/executor.ts', '#callUser')])).toBe('test-runtime')
  // A runner frame the test body called is that frame's.
  expect(phaseOf([src('expect/src/index.ts', 'toBe'), user, call])).toBe('test-runtime')
})

test("user code under the loader's evaluate is module-evaluate", () => {
  const run = src('loader/src/internal/registry.ts', 'run')
  expect(phaseOf([user, run])).toBe('module-evaluate')
  expect(phaseOf([user, src('loader/src/internal/registry.ts', 'Registry.#evaluateSync')])).toBe(
    'module-evaluate',
  )
  expect(phaseOf([run])).toBe('module-load')
  // A different function of the same file is not an evaluate.
  expect(phaseOf([user, src('loader/src/internal/registry.ts', 'load')])).toBe('module-load')
})

test("a sample in the worker's start window is worker-start and nowhere else", () => {
  const stack = [src('loader/src/internal/records.ts', 'recordFor')]
  expect(classifySample(stack, SOURCE, { inStartWindow: true }).phase).toBe('worker-start')
  expect(classifySample([native], SOURCE, { inStartWindow: true }).phase).toBe('worker-start')
  expect(classifySample(stack, SOURCE).phase).toBe('module-load')
})

test("V8's special nodes are rows of their own", () => {
  expect(phaseOf([frame('(garbage collector)')])).toBe('gc')
  expect(phaseOf([frame('(program)')])).toBe('program')
  expect(phaseOf([frame('(idle)')])).toBe('idle')
  expect(classifySample([frame('(idle)')], SOURCE, { inStartWindow: true }).phase).toBe('idle')
})

test('a stack with no runner frame is unattributed', () => {
  expect(phaseOf([user, node])).toBe('unattributed')
  expect(phaseOf([])).toBe('unattributed')
  // A generated suite is not the runner's, even inside packages/.
  expect(ownedOf(user, SOURCE)).toBeUndefined()
})

test('the structural rows count the function and what it calls', () => {
  const structural = (stack: CpuFrame[], inStartWindow = false) =>
    classifySample(stack, SOURCE, { inStartWindow }).structural
  const process = src('env-shared/src/process.ts', 'createFileProcess')
  const copy = src('env-shared/src/process.ts', 'deepCopy')
  expect(structural([copy, process])).toEqual(['process-copy'])
  expect(phaseOf([copy, process])).toBe('environment')
  expect(structural([src('loader/src/loader.ts', 'fileRegistry')])).toEqual(['file-registry'])
  expect(structural([user, src('loader/src/internal/records.ts', 'wrapperScript')])).toEqual([
    'wrapper-compile',
  ])
  expect(structural([src('loader/src/internal/records.ts', 'runWrapper')])).toEqual([
    'wrapper-compile',
  ])
  expect(structural([src('core/src/runtime.ts', 'collect')])).toEqual([])
})

test('fork-start is the bootstrap and startWorker inside the start window only', () => {
  const boot = src('orchestrator/src/worker/bootstrap.ts', '')
  const start = src('orchestrator/src/worker/start.ts', 'startWorker')
  expect(classifySample([start, boot], SOURCE, { inStartWindow: true }).structural).toEqual([
    'fork-start',
  ])
  expect(classifySample([native, boot], SOURCE, { inStartWindow: true }).structural).toEqual([
    'fork-start',
  ])
  expect(classifySample([start, boot], SOURCE).structural).toEqual([])
})

test('a worker is running a file when runFile is on its stack', () => {
  expect(isFileRun(src('orchestrator/src/worker/runtime/runner.ts', 'runFile'), SOURCE)).toBe(true)
  expect(isFileRun(src('core/src/runtime.ts', 'runFile'), SOURCE)).toBe(true)
  expect(isFileRun(src('core/src/runtime.ts', 'collect'), SOURCE)).toBe(false)
  expect(isFileRun(user, SOURCE)).toBe(false)
  expect(isFileRun(dist('worker/main.js', 'runFile$1'), BUILT)).toBe(true)
  // The coordinator's own `runFile`, its dispatch of a file, which an in-band process holds too.
  expect(isFileRun(src('orchestrator/src/run.ts', 'runFile'), SOURCE)).toBe(false)
  expect(isFileRun(dist('coordinator.js', 'runFile$1'), BUILT)).toBe(false)
})

test("the loading rows count linking, record building, the transform cache's reads and context creation, inclusive", () => {
  const structural = (stack: CpuFrame[], roots: PhaseRoots = SOURCE) =>
    classifySample(stack, roots, { worker: true }).structural
  const records = (fn: string) => src('loader/src/internal/records.ts', fn)
  expect(structural([user, records('linkAsync')])).toEqual(['link'])
  expect(structural([records('linkSync')])).toEqual(['link'])
  expect(structural([records('linkInlinedExternal'), records('linkAsync')])).toEqual(['link'])
  const read = src('transform/src/cache/store.ts', 'get')
  // A transform cache read is inside a record's building, so both rows count it.
  expect(
    structural([read, src('transform/src/pipeline.ts', 'transform'), records('recordFor')]),
  ).toEqual(['record-build', 'transform-cache-read'])
  // `get` anywhere else is not a cache read.
  expect(structural([src('loader/src/internal/registry.ts', 'get')])).toEqual([])
  expect(structural([src('env-node/src/environment.ts', 'setUpContext')])).toEqual([
    'context-create',
  ])
  expect(structural([src('env-jsdom/src/window.ts', 'createDom')])).toEqual(['context-create'])
  // In a built chunk the cache read is held to its region's source file.
  const chunk = 'loading.js'
  const regions: PhaseRoots = {
    ...BUILT,
    regions: new Map([
      [
        chunk,
        [
          { line: 0, source: 'loader/src/internal/records.ts' },
          { line: 100, source: 'transform/src/cache/store.ts' },
        ],
      ],
    ]),
  }
  const at = (fn: string, line: number): CpuFrame => ({ ...dist(chunk, fn), lineNumber: line })
  expect(structural([at('get', 120)], regions)).toEqual(['transform-cache-read'])
  expect(structural([at('get', 20)], regions)).toEqual([])
})

test('a runner frame no rule places is the coordinator in the coordinator and unattributed in a worker', () => {
  const stack = [src('config/src/load.ts', 'load')]
  expect(classifySample(stack, SOURCE).phase).toBe('coordinator')
  expect(classifySample(stack, SOURCE, { worker: false }).phase).toBe('coordinator')
  expect(classifySample(stack, SOURCE, { worker: true }).phase).toBe('unattributed')
  // The built roots agree: a chunk no rule names.
  const chunk = [dist('cli.js', 'main')]
  expect(classifySample(chunk, BUILT).phase).toBe('coordinator')
  expect(classifySample(chunk, BUILT, { worker: true }).phase).toBe('unattributed')
  // Placed frames are the same in both.
  const placed = [src('core/src/index.ts', 'x')]
  expect(classifySample(placed, SOURCE, { worker: true }).phase).toBe('test-runtime')
})

test("the dialects' and the umbrella's worker-side source is test-runtime, as the built shared chunk is", () => {
  for (const file of [
    'dialect-jest/src/runtime/vendor/matchers.ts',
    'dialect-jest/src/each/vendor/each.ts',
    'dialect-vitest/src/vendor/chai.ts',
    'dialect-jest/src/expect-policy.ts',
    'dialect-jest/src/mock-policy.ts',
    'dialect-jest/src/jest-require.ts',
    'provino/src/globals.ts',
    'provino/src/globals-native/index.ts',
  ]) {
    expect(phaseOf([src(file, 'x')]), file).toBe('test-runtime')
    expect(classifySample([src(file, 'x')], SOURCE, { worker: true }).phase, file).toBe(
      'test-runtime',
    )
  }
  // The coordinator's own umbrella files stay the coordinator's.
  expect(phaseOf([src('provino/src/cli.ts', 'main')])).toBe('coordinator')
})

test('built chunks map to phases by chunk name', () => {
  expect(phaseOf([dist('coordinator.js', 'runProject')], BUILT)).toBe('coordinator')
  expect(phaseOf([dist('cli.js', 'main')], BUILT)).toBe('coordinator')
  expect(phaseOf([dist('worker/env-node.js', 'setup')], BUILT)).toBe('environment')
  expect(phaseOf([dist('worker/bootstrap.js', 'start')], BUILT)).toBe('messaging')
  expect(phaseOf([dist('reporting.js', 'print')], BUILT)).toBe('reporting')
  expect(phaseOf([dist('live.js', 'frame')], BUILT)).toBe('reporting')
  expect(phaseOf([dist('worker/main.js', 'main')], BUILT)).toBe('test-runtime')
  // A dist file's own node_modules and the sources a built run never loads are not the runner's.
  expect(
    ownedOf(frame('x', '/repo/packages/provino/dist/node_modules/x/index.js'), BUILT),
  ).toBeUndefined()
  expect(ownedOf(src('core/src/index.ts', 'x'), BUILT)).toBeUndefined()
})

test('in loading.js and shared.js a chunk default gives way to a function rule of the same chunk', () => {
  const helper = dist('loading.js', 'visit')
  expect(phaseOf([helper], BUILT)).toBe('module-load')
  expect(phaseOf([helper, dist('loading.js', 'transformOxc')], BUILT)).toBe('transform')
  expect(phaseOf([native, helper, dist('loading.js', 'resolveWith')], BUILT)).toBe('resolve')
  // A rule further out in another chunk does not reach into this one.
  expect(phaseOf([helper, dist('shared.js', 'createFileProcess')], BUILT)).toBe('module-load')
  expect(phaseOf([dist('shared.js', 'expectTable')], BUILT)).toBe('test-runtime')
  expect(phaseOf([dist('shared.js', 'prepareEnvironment')], BUILT)).toBe('environment')
})

test("built function rules: test bodies and module evaluation, with a bundler's name suffix", () => {
  expect(phaseOf([user, dist('shared.js', 'provinoUserCall')], BUILT)).toBe('test-bodies')
  expect(phaseOf([user, dist('loading.js', 'run$1')], BUILT)).toBe('module-evaluate')
  expect(phaseOf([dist('loading.js', 'run')], BUILT)).toBe('module-load')
  const structural = classifySample([dist('loading.js', 'wrapperScript')], BUILT).structural
  expect(structural).toEqual(['wrapper-compile'])
})

test('the self roots are the installed runner; packages/*/src there is the code under test', () => {
  const runner = (file: string, fn: string) =>
    frame(fn, `/repo/node_modules/provino-runner/dist/${file}`)
  const underTest = src('core/src/runtime.ts', 'collect')
  expect(ownedOf(underTest, SELF)).toBeUndefined()
  expect(phaseOf([underTest, user, runner('shared.js', 'provinoUserCall')], SELF)).toBe(
    'test-bodies',
  )
  expect(phaseOf([runner('loading.js', 'visit'), runner('loading.js', 'transformOxc')], SELF)).toBe(
    'transform',
  )
  expect(phaseOf([underTest], SELF)).toBe('unattributed')
})

// A built dist whose chunks hold the bundler's region comments, one text per chunk.
function builtWith(chunks: Readonly<Record<string, readonly string[]>>): PhaseRoots {
  const regions = new Map<string, readonly Region[]>()
  for (const [name, lines] of Object.entries(chunks))
    regions.set(name, parseRegions(lines.join('\n')))
  return { kind: 'built', root: ROOT, regions }
}

const at = (root: string, file: string, fn: string, lineNumber: number): CpuFrame => ({
  ...frame(fn, join(root, file)),
  lineNumber,
})

test("a built frame is placed by the bundle's region comment, as its source file would be", () => {
  const roots = builtWith({
    'shared.js': [
      '// ../policy/src/neutral.ts', // 0
      'const a = 1', // 1
      '// ../env-shared/src/restore.ts', // 2
      'function snapshotProperties() {}', // 3
      '// ../env-jsdom/src/window.ts', // 4
      'function createDom() {}', // 5
      '// ../rpc/src/links.ts', // 6
      'function post() {}', // 7
      '// ../expect/src/slot.ts', // 8
      'function slot() {}', // 9
    ],
    'loading.js': ['// ../transform/src/pipeline.ts', 'function visit() {}'],
  })
  const root = ROOT
  expect(phaseOf([at(root, 'shared.js', 'snapshotProperties', 3)], roots)).toBe('environment')
  expect(phaseOf([at(root, 'shared.js', 'restore', 2)], roots)).toBe('environment')
  expect(phaseOf([at(root, 'shared.js', 'createDom', 5)], roots)).toBe('environment')
  expect(phaseOf([at(root, 'shared.js', 'post', 7)], roots)).toBe('messaging')
  expect(phaseOf([at(root, 'shared.js', 'slot', 9)], roots)).toBe('test-runtime')
  // A package no rule names keeps the chunk's default.
  expect(phaseOf([at(root, 'shared.js', 'a', 1)], roots)).toBe('test-runtime')
  expect(phaseOf([at(root, 'shared.js', 'x', 0)], roots)).toBe('test-runtime')
  // A package's region beats the chunk default of a chunk that holds several.
  expect(phaseOf([at(root, 'loading.js', 'visit', 1)], roots)).toBe('transform')
  // A chunk the map has no regions for falls back to its name.
  expect(phaseOf([frame('x', join(root, 'worker/main.js'))], roots)).toBe('test-runtime')
  expect(phaseOf([dist('shared.js', 'x')], BUILT)).toBe('test-runtime')
})

test("a console capture's post, called from a test body, counts to the test body", () => {
  // Pins what the weak chunk default does today: `post` is in `shared.js` (placed `messaging` by its
  // region, weakly), under user code, under core's call frame in the same chunk, so the call frame's
  // rule decides and the write counts to `test-bodies`, not `messaging`.
  const roots = builtWith({
    'shared.js': [
      '// ../core/src/executor/user-call.ts', // 0
      'function provinoUserCall() {}', // 1
      '// ../orchestrator/src/worker/console.ts', // 2
      'function post() {}', // 3
    ],
  })
  const call = at(ROOT, 'shared.js', 'provinoUserCall', 1)
  const post = at(ROOT, 'shared.js', 'post', 3)
  expect(phaseOf([post, user, call], roots)).toBe('test-bodies')
  // Without a test body between them, the same stack is messaging's.
  expect(phaseOf([post], roots)).toBe('messaging')
})

test('a frame named toString or constructor is not a special node', () => {
  for (const name of ['toString', 'constructor', 'hasOwnProperty']) {
    expect(phaseOf([src('core/src/index.ts', name)]), name).toBe('test-runtime')
    expect(phaseOf([frame(name)]), name).toBe('unattributed')
  }
  expect(phaseOf([frame('(garbage collector)')])).toBe('gc')
})

test('every function name the rules read still appears in a package source', async () => {
  // A renamed function would quietly move its samples to unattributed or the coordinator row. The
  // bench's own sources hold the names too, so they are left out.
  const packages = join(DEFAULT_PATHS.repoRoot, 'packages')
  const sources: string[] = []
  for (const entry of await readdir(packages, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'bench') continue
    const src = join(packages, entry.name, 'src')
    const names = await readdir(src, { recursive: true }).catch(() => [])
    for (const name of names) {
      if (name.endsWith('.ts') && !/\.test(?:-d)?\.ts$/.test(name)) {
        sources.push(await readFile(join(src, name), 'utf8'))
      }
    }
  }
  const text = sources.join('\n')
  const missing = RULE_FUNCTIONS.filter((name) => !new RegExp(`\\b${name}\\b`).test(text))
  expect(missing).toEqual([])
})
