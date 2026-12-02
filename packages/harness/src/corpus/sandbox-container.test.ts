// The Linux half of the corpus sandbox (T12.14): inside the bench container started with
// `--network none` there is no profile to apply, so the probe proves the container itself is the
// boundary, and fails closed when it is not. The macOS profile is covered by `sandbox.test.ts`.
import assert from 'node:assert/strict'
import { test } from 'provino'
import { HarnessError } from '../errors.ts'
import {
  CONTAINER_CANARY,
  CONTAINER_ENV,
  evaluateProbe,
  isolationWrap,
  type ProbeAttempt,
  parseProbeOutput,
  runProbe,
  sandboxKind,
} from './sandbox.ts'
import { fakeDeps, finished, tempDir } from './test-support.ts'

const IN_CONTAINER = { [CONTAINER_ENV]: '1' }

function code(expected: string) {
  return (error: unknown) => error instanceof HarnessError && error.code === expected
}

// What the child prints inside `--network none` as an unprivileged user: no route out, the planted
// root-only files refused, no host socket mounted, loopback up.
const CONTAINED: ProbeAttempt[] = [
  { name: 'tcp', outcome: 'error', code: 'ENETUNREACH' },
  { name: 'dns', outcome: 'error', code: 'EAI_AGAIN' },
  { name: 'https', outcome: 'error', code: 'EAI_AGAIN' },
  { name: 'socket', outcome: 'error', code: 'ENOENT' },
  { name: 'canary', outcome: 'error', code: 'EACCES' },
  { name: 'ssh', outcome: 'error', code: 'EACCES' },
  { name: 'netns', outcome: 'ok' },
  { name: 'loopback', outcome: 'ok' },
]

function replace(name: string, attempt: ProbeAttempt | undefined): ProbeAttempt[] {
  return [...CONTAINED.filter((entry) => entry.name !== name), ...(attempt ? [attempt] : [])]
}

function output(attempts: readonly ProbeAttempt[]): string {
  return `${attempts.map((attempt) => JSON.stringify(attempt)).join('\n')}\n`
}

test('a Linux sandbox exists only inside the bench container', () => {
  assert.equal(sandboxKind('linux', IN_CONTAINER), 'container')
  assert.throws(() => sandboxKind('linux', {}), code('HARNESS_CORPUS_NO_SANDBOX'))
  assert.throws(
    () => sandboxKind('linux', { [CONTAINER_ENV]: '0' }),
    code('HARNESS_CORPUS_NO_SANDBOX'),
  )
  assert.throws(() => sandboxKind('win32', IN_CONTAINER), code('HARNESS_CORPUS_NO_SANDBOX'))
  assert.equal(sandboxKind('darwin', {}), 'seatbelt')
})

test('the netns attempt is read from the child like any other', () => {
  assert.deepEqual(parseProbeOutput(output([{ name: 'netns', outcome: 'ok' }])), [
    { name: 'netns', outcome: 'ok' },
  ])
})

test('a contained probe passes with no control run: the network attempts failed with the namespace empty', () => {
  const verdict = evaluateProbe(CONTAINED, undefined, 'container')
  assert.equal(verdict.ok, true, verdict.problems.join('; '))
  assert.match(verdict.lines.join('\n'), /socket\s+blocked \(ENOENT; best-effort/)
})

test('without an empty network namespace a failed network attempt proves nothing', () => {
  for (const missing of [
    undefined,
    { name: 'netns', outcome: 'error', code: 'ENETWORK_PRESENT' } as const,
  ]) {
    const verdict = evaluateProbe(replace('netns', missing), undefined, 'container')
    assert.equal(verdict.ok, false)
    assert.match(verdict.problems.join('\n'), /netns/)
  }
})

test('every blocked attempt that works inside the container is a leak', () => {
  for (const name of ['tcp', 'dns', 'https', 'socket', 'canary', 'ssh'] as const) {
    const verdict = evaluateProbe(replace(name, { name, outcome: 'ok' }), undefined, 'container')
    assert.equal(verdict.ok, false, name)
    assert.match(verdict.lines.join('\n'), new RegExp(`${name}\\s+LEAK`))
  }
})

test('the canary and ssh files must be refused, not merely absent', () => {
  for (const name of ['canary', 'ssh'] as const) {
    for (const failure of ['ENOENT', 'ETIMEDOUT']) {
      const verdict = evaluateProbe(
        replace(name, { name, outcome: 'error', code: failure }),
        undefined,
        'container',
      )
      assert.equal(verdict.ok, false, `${name} ${failure}`)
      assert.match(verdict.lines.join('\n'), new RegExp(`${name}\\s+INCONCLUSIVE`))
    }
    assert.equal(
      evaluateProbe(
        replace(name, { name, outcome: 'error', code: 'EPERM' }),
        undefined,
        'container',
      ).ok,
      true,
    )
  }
})

test('a missing attempt, a timeout and a dead loopback fail closed', () => {
  for (const name of ['tcp', 'canary', 'socket']) {
    assert.equal(evaluateProbe(replace(name, undefined), undefined, 'container').ok, false, name)
  }
  assert.equal(
    evaluateProbe(replace('tcp', { name: 'tcp', outcome: 'timeout' }), undefined, 'container').ok,
    false,
  )
  assert.equal(evaluateProbe(replace('loopback', undefined), undefined, 'container').ok, false)
})

test('the macOS verdict is unchanged: a failure with no denial code and no control is inconclusive', () => {
  const mac = CONTAINED.filter((attempt) => attempt.name !== 'netns')
  assert.equal(evaluateProbe(mac).ok, false)
})

test('runProbe in the container runs the child once, unwrapped, against the planted files', async () => {
  const workRoot = await tempDir('probe-container')
  const home = await tempDir('probe-container-home')
  const deps = fakeDeps(() => finished(0, output(CONTAINED)))
  let listened = false
  const verdict = await runProbe({
    workRoot,
    platform: 'linux',
    env: IN_CONTAINER,
    home,
    deps,
    listen: async () => {
      listened = true
      return { path: '/x', close: async () => {} }
    },
  })
  assert.equal(verdict.ok, true)
  assert.equal(
    deps.calls.length,
    1,
    'there is no control run: the container has no network to compare',
  )
  assert.equal(listened, false, 'no host socket is made for the child to reach')
  const [call] = deps.calls
  assert.equal(call?.command, process.execPath)
  assert.ok(call?.args.includes('--container'))
  assert.equal(call?.args[(call?.args.indexOf('--canary') ?? -1) + 1], CONTAINER_CANARY)
  assert.equal(
    call?.args[(call?.args.indexOf('--ssh') ?? -1) + 1],
    `${home}/.ssh/provino-probe-canary`,
  )
  assert.ok(!call?.args.includes('--socket'))
})

test('runProbe in the container refuses to pass on a leak, on no output, and off the container', async () => {
  const workRoot = await tempDir('probe-container-leak')
  const common = {
    workRoot,
    platform: 'linux',
    env: IN_CONTAINER,
    home: await tempDir('h'),
  } as const
  await assert.rejects(
    runProbe({
      ...common,
      deps: fakeDeps(() => finished(0, output(replace('https', { name: 'https', outcome: 'ok' })))),
    }),
    code('HARNESS_CORPUS_SANDBOX_LEAK'),
  )
  await assert.rejects(
    runProbe({ ...common, deps: fakeDeps(() => finished(1, '')) }),
    code('HARNESS_CORPUS_SANDBOX_LEAK'),
  )
  const outside = fakeDeps(() => finished(0, output(CONTAINED)))
  await assert.rejects(
    runProbe({ ...common, env: {}, deps: outside }),
    code('HARNESS_CORPUS_NO_SANDBOX'),
  )
  assert.equal(outside.calls.length, 0)
})

test('isolationWrap wraps in the profile on macOS, and not at all in the container', async () => {
  const runDir = await tempDir('wrap-run')
  const workRoot = await tempDir('wrap-root')
  const mac = await isolationWrap({
    runDir,
    workRoot,
    platform: 'darwin',
    env: {},
    home: '/Users/x',
  })
  assert.equal(mac?.('/usr/bin/node', ['a.js']).command, '/usr/bin/sandbox-exec')
  const box = await isolationWrap({ runDir, workRoot, platform: 'linux', env: IN_CONTAINER })
  assert.equal(box, undefined)
  await assert.rejects(
    isolationWrap({ runDir, workRoot, platform: 'linux', env: {} }),
    code('HARNESS_CORPUS_NO_SANDBOX'),
  )
})
