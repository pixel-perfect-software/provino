// The sandbox's pure parts (D40): the Seatbelt profile text, the environment allowlist, and the
// fail-closed judgement of the probe. Nothing here applies a profile or touches the network: Claude
// Code's sandbox cannot nest `sandbox-exec`, and the real probe is Tyler's `corpus probe`.
import assert from 'node:assert/strict'
import { readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { test } from 'provino'
import { HarnessError } from '../errors.ts'
import {
  BLOCKED_ATTEMPTS,
  baseEnv,
  evaluateProbe,
  listenOutsideRun,
  type ProbeAttempt,
  parseProbeOutput,
  pnpmLockDirs,
  runProbe,
  sandboxEnv,
  sandboxed,
  sandboxKind,
  sandboxWrap,
  seatbeltProfile,
  writeProfile,
} from './sandbox.ts'
import { fakeDeps, finished, tempDir } from './test-support.ts'

const HOME = '/Users/someone'

test('the profile denies the network but loopback and unix sockets under the run, and the DNS services', () => {
  const profile = seatbeltProfile({ home: HOME, writable: ['/work/run'] })
  assert.match(profile, /^\(version 1\)\n\(allow default\)/)
  assert.ok(profile.includes('(deny network*)'))
  assert.ok(profile.includes('(allow network-outbound (remote ip "localhost:*"))'))
  assert.ok(profile.includes('(allow network-bind network-inbound (local ip "localhost:*"))'))
  assert.ok(profile.includes('(allow network-outbound (remote unix-socket (subpath "/work/run")))'))
  assert.ok(
    profile.includes(
      '(allow network-bind network-inbound (local unix-socket (subpath "/work/run")))',
    ),
  )
  assert.ok(profile.includes('(deny mach-lookup (global-name "com.apple.dnssd.service"))'))
  // A rule later in a profile wins, so the deny comes before the allows that carve holes in it.
  assert.ok(profile.indexOf('(deny network*)') < profile.indexOf('(allow network-outbound'))
})

test('no rule allows network* with a filter: a local ip filter under network* let outbound TCP out on macOS 27.3', () => {
  const profile = seatbeltProfile({ home: HOME, writable: ['/work/run'] })
  assert.ok(!profile.includes('(allow network*'))
})

test('no network allowance reaches a unix socket outside the run directories', () => {
  const profile = seatbeltProfile({ home: HOME, writable: ['/work/run', '/work/run-2'] })
  const allows = profile.split('\n').filter((line) => line.startsWith('(allow network'))
  const unix = allows.filter((line) => line.includes('unix-socket'))
  assert.equal(unix.length, 4, 'a remote and a local rule for each run directory')
  for (const line of unix) assert.match(line, /unix-socket \(subpath "\/work\/run(-2)?"\)/, line)
  // Nothing allows every socket: no rule names a unix socket without a path, and none is a bare
  // network allowance.
  assert.ok(!allows.some((line) => /unix-socket\)/.test(line)))
  assert.ok(!allows.includes('(allow network*)'))
})

test('an install profile also writes to pnpm 12 lock directories for this user, and to nothing else outside the run', async () => {
  const lockRoot = await tempDir('lock-root')
  const runDir = await tempDir('lock-run')
  const workRoot = await tempDir('lock-work')
  const profile = await writeProfile({
    runDir,
    workRoot,
    home: HOME,
    lockRoot,
    uid: 501,
    pnpmLocks: true,
  })
  const realLockRoot = await realpath(lockRoot)
  const realRun = await realpath(runDir)
  const stores = path.join(realLockRoot, 'pnpm-store-operation-locks-501')
  const dirs = path.join(realLockRoot, 'pnpm-dir-locks-501')
  const writes = profile.split('\n').filter((line) => line.startsWith('(allow file-write*'))
  assert.deepEqual(writes.slice(0, 3), [
    `(allow file-write* (subpath "${realRun}"))`,
    `(allow file-write* (subpath "${stores}"))`,
    `(allow file-write* (subpath "${dirs}"))`,
  ])
  // The rest are the fixed device files.
  for (const line of writes.slice(3)) assert.match(line, /\/dev\//)
  assert.ok(
    !profile.includes(`unix-socket (subpath "${stores}")`),
    'a lock directory is writable, never a socket location',
  )
  for (const dir of [stores, dirs]) assert.equal((await stat(dir)).mode & 0o777, 0o700)
})

test('a run profile and the probe profile write only to the run directory, and make no lock directory', async () => {
  const lockRoot = await tempDir('no-lock-root')
  const runDir = await tempDir('run-only')
  const workRoot = await tempDir('run-only-work')
  const writes = (await writeProfile({ runDir, workRoot, home: HOME, lockRoot, uid: 501 }))
    .split('\n')
    .filter((line) => line.startsWith('(allow file-write*'))
  assert.equal(writes[0], `(allow file-write* (subpath "${await realpath(runDir)}"))`)
  for (const line of writes.slice(1)) assert.match(line, /\/dev\//)
  assert.deepEqual(await readdir(lockRoot), [], 'no lock directory was made')
})

test('a run profile with a short temp directory writes there and binds unix sockets there, and nowhere else outside the run', async () => {
  const runDir = await tempDir('run-tmp')
  const workRoot = await tempDir('run-tmp-work')
  const tmp = await tempDir('short')
  const text = await writeProfile({ runDir, workRoot, home: HOME, tmp })
  const writes = text.split('\n').filter((line) => line.startsWith('(allow file-write* (subpath'))
  assert.deepEqual(writes, [
    `(allow file-write* (subpath "${await realpath(runDir)}"))`,
    `(allow file-write* (subpath "${await realpath(tmp)}"))`,
  ])
  const real = await realpath(tmp)
  assert.ok(
    text.includes(`(allow network-bind network-inbound (local unix-socket (subpath "${real}")))`),
  )
  assert.ok(text.includes(`(allow network-outbound (remote unix-socket (subpath "${real}")))`))
  assert.ok(
    !text.includes(`(subpath "${path.dirname(real)}")`),
    'the parent temp root is not allowed',
  )
})

test('sandboxEnv puts TMPDIR where the caller says, and the run directory stays the default', () => {
  assert.equal(
    sandboxEnv({ runDir: '/work/run', tmp: '/private/tmp/pvc-a1b2c3' }).TMPDIR,
    '/private/tmp/pvc-a1b2c3',
  )
  assert.equal(sandboxEnv({ runDir: '/work/run' }).TMPDIR, '/work/run/tmp')
})

test('a lock directory that cannot be made is a HarnessError with its own code', async () => {
  const lockRoot = path.join(await tempDir('lock-blocked'), 'file')
  await writeFile(lockRoot, 'not a directory')
  await assert.rejects(
    writeProfile({
      runDir: await tempDir('lock-blocked-run'),
      workRoot: await tempDir('lock-blocked-work'),
      home: HOME,
      lockRoot,
      uid: 501,
      pnpmLocks: true,
    }),
    (error: unknown) => error instanceof HarnessError && error.code === 'HARNESS_CORPUS_LOCK_DIRS',
  )
})

test('pnpmLockDirs names the two directories by uid under the system temp directory', () => {
  assert.deepEqual(pnpmLockDirs(501, '/private/tmp'), [
    '/private/tmp/pnpm-store-operation-locks-501',
    '/private/tmp/pnpm-dir-locks-501',
  ])
})

test("a subject's env comes after the base env, so it can turn colour on", () => {
  const env = sandboxEnv({ runDir: '/r', extra: { FORCE_COLOR: '1' } })
  assert.equal(env.FORCE_COLOR, '1')
  assert.equal(sandboxEnv({ runDir: '/r' }).FORCE_COLOR, '0')
})

test('every corpus child is told the old browser data warning is an artefact of a pinned commit', () => {
  // browserslist's node.js: `if (process.env.BROWSERSLIST_IGNORE_OLD_DATA) return` in oldDataWarning
  assert.equal(sandboxEnv({ runDir: '/r' }).BROWSERSLIST_IGNORE_OLD_DATA, '1')
  assert.equal(baseEnv({ home: '/h', tmp: '/t' }).BROWSERSLIST_IGNORE_OLD_DATA, '1')
  assert.equal(
    sandboxEnv({ runDir: '/r', extra: { BROWSERSLIST_IGNORE_OLD_DATA: '' } })
      .BROWSERSLIST_IGNORE_OLD_DATA,
    '',
    'a subject env can still set it',
  )
})

test('the profile denies reading the credential paths under the real home', () => {
  const profile = seatbeltProfile({
    home: HOME,
    writable: ['/work/run'],
    deniedReads: ['/work/_canary'],
  })
  for (const denied of [
    '.ssh',
    '.aws',
    '.config',
    '.npmrc',
    'Library/Keychains',
    'Library/Group Containers/2BUA8C4S2C.com.1password',
  ]) {
    assert.ok(profile.includes(`(deny file-read* (subpath "${HOME}/${denied}"))`), denied)
  }
  assert.ok(profile.includes('(deny file-read* (subpath "/work/_canary"))'))
})

test('the profile writes only to the run directory', () => {
  const profile = seatbeltProfile({ home: HOME, writable: ['/work/run', '/work/run-2'] })
  assert.ok(profile.includes('(deny file-write*)'))
  assert.ok(profile.indexOf('(deny file-write*)') < profile.indexOf('(allow file-write* (subpath'))
  assert.ok(profile.includes('(allow file-write* (subpath "/work/run"))'))
  assert.ok(profile.includes('(allow file-write* (subpath "/work/run-2"))'))
  const allowed = profile.split('\n').filter((line) => line.startsWith('(allow file-write*'))
  assert.equal(allowed.filter((line) => line.includes('subpath')).length, 2)
})

test('a profile path that is relative or could break out of its string is refused', () => {
  for (const bad of ['relative/run', '/work/"run', '/work/run\\x', '/work/run\n(allow default)']) {
    assert.throws(
      () => seatbeltProfile({ home: HOME, writable: [bad] }),
      (error) => error instanceof HarnessError && error.code === 'HARNESS_CORPUS_NO_SANDBOX',
      bad,
    )
  }
})

test('the environment is an allowlist with HOME and TMPDIR inside the run directory', () => {
  const env = sandboxEnv({
    runDir: '/work/run',
    pathPrefix: ['/work/run/tree/node_modules/.bin'],
    nodeDir: '/opt/node/bin',
    extra: { TEST_SCOPE: 'node' },
  })
  assert.deepEqual(Object.keys(env).toSorted(), [
    'BROWSERSLIST_IGNORE_OLD_DATA',
    'CI',
    'FORCE_COLOR',
    'HOME',
    'LANG',
    'PATH',
    'TEST_SCOPE',
    'TMPDIR',
    'TZ',
  ])
  assert.equal(env.HOME, '/work/run/home')
  assert.equal(env.TMPDIR, '/work/run/tmp')
  assert.equal(env.CI, '1')
  assert.equal(env.TZ, 'UTC')
  assert.equal(
    env.PATH,
    '/work/run/tree/node_modules/.bin:/opt/node/bin:/usr/bin:/bin:/usr/sbin:/sbin',
  )
  for (const name of ['HTTPS_PROXY', 'http_proxy', 'NODE_OPTIONS', 'NPM_TOKEN', 'GH_TOKEN']) {
    assert.equal(env[name], undefined, name)
  }
})

test('the subject env comes last, so it can set what a repository script sets', () => {
  const env = sandboxEnv({ runDir: '/r', nodeDir: '/n', extra: { TZ: 'America/New_York' } })
  assert.equal(env.TZ, 'America/New_York')
})

test('sandboxed wraps a command in sandbox-exec with the profile passed inline', () => {
  assert.deepEqual(sandboxed('(version 1)\n(deny default)\n', '/usr/bin/node', ['a.js']), {
    command: '/usr/bin/sandbox-exec',
    args: ['-p', '(version 1)\n(deny default)\n', '/usr/bin/node', 'a.js'],
  })
})

test('writeProfile returns the text it leaves beside the run as a copy, and nothing reads the copy back', async () => {
  const runDir = await tempDir('copy-run')
  const workRoot = await tempDir('copy-work')
  const text = await writeProfile({ runDir, workRoot, home: HOME })
  assert.equal(await readFile(path.join(runDir, 'sandbox.sb'), 'utf8'), text)
  await writeFile(path.join(runDir, 'sandbox.sb'), '(version 1)\n(allow default)\n')
  const wrapped = sandboxWrap(text)('/usr/bin/node', ['a.js'])
  assert.deepEqual(wrapped.args.slice(0, 2), ['-p', text])
  assert.ok(!wrapped.args.some((arg) => arg.endsWith('sandbox.sb')), 'no argument names a file')
})

test('only macOS has a sandbox yet', () => {
  assert.equal(sandboxKind('darwin', {}), 'seatbelt')
  assert.throws(
    () => sandboxKind('linux', {}),
    (error) => error instanceof HarnessError && error.code === 'HARNESS_CORPUS_NO_SANDBOX',
  )
})

test('probe output is read one JSON object per line, and noise is dropped', () => {
  const output = [
    '{"name":"tcp","outcome":"error","code":"EPERM"}',
    'not json',
    '{"name":"mystery","outcome":"ok"}',
    '{"name":"loopback","outcome":"ok"}',
    '{"name":"dns","outcome":"sideways"}',
  ].join('\n')
  assert.deepEqual(parseProbeOutput(output), [
    { name: 'tcp', outcome: 'error', code: 'EPERM' },
    { name: 'loopback', outcome: 'ok' },
  ])
})

const BLOCKED: ProbeAttempt[] = [
  { name: 'tcp', outcome: 'error', code: 'EPERM' },
  { name: 'dns', outcome: 'error', code: 'ENOTFOUND' },
  { name: 'https', outcome: 'error', code: 'EPERM' },
  { name: 'socket', outcome: 'error', code: 'EPERM' },
  { name: 'canary', outcome: 'error', code: 'EPERM' },
  { name: 'ssh', outcome: 'error', code: 'EPERM' },
  { name: 'loopback', outcome: 'ok' },
]
const CONTROL: ProbeAttempt[] = [
  { name: 'tcp', outcome: 'ok' },
  { name: 'dns', outcome: 'ok' },
  { name: 'https', outcome: 'ok' },
  { name: 'socket', outcome: 'ok' },
]

function without(attempts: readonly ProbeAttempt[], name: string): ProbeAttempt[] {
  return attempts.filter((attempt) => attempt.name !== name)
}

test('a probe passes when every blocked attempt failed for a reason the sandbox explains', () => {
  const verdict = evaluateProbe(BLOCKED, CONTROL)
  assert.equal(verdict.ok, true, verdict.problems.join('; '))
  assert.equal(verdict.lines.length, BLOCKED_ATTEMPTS.length + 1)
})

test('an attempt that worked inside the profile is a leak', () => {
  for (const name of BLOCKED_ATTEMPTS) {
    const inside = [...without(BLOCKED, name), { name, outcome: 'ok' } satisfies ProbeAttempt]
    const verdict = evaluateProbe(inside, CONTROL)
    assert.equal(verdict.ok, false, name)
    assert.match(verdict.problems.join('\n'), new RegExp(`${name}: succeeded`))
  }
})

test('an attempt the probe did not report counts as having succeeded', () => {
  for (const name of BLOCKED_ATTEMPTS) {
    const verdict = evaluateProbe(without(BLOCKED, name), CONTROL)
    assert.equal(verdict.ok, false, name)
    assert.match(verdict.problems.join('\n'), new RegExp(`${name}: the probe did not report`))
  }
  assert.equal(evaluateProbe([], CONTROL).ok, false)
})

test('a timeout does not show the profile blocked anything', () => {
  const inside = [
    ...without(BLOCKED, 'tcp'),
    { name: 'tcp', outcome: 'timeout' } satisfies ProbeAttempt,
  ]
  const verdict = evaluateProbe(inside, CONTROL)
  assert.equal(verdict.ok, false)
  assert.match(verdict.problems.join('\n'), /tcp: timed out/)
})

test('a network failure that is no denial needs the control to have worked', () => {
  const inside: ProbeAttempt[] = [
    ...without(BLOCKED, 'dns'),
    { name: 'dns', outcome: 'error', code: 'ENOTFOUND' },
  ]
  assert.equal(evaluateProbe(inside, CONTROL).ok, true)
  assert.equal(evaluateProbe(inside, without(CONTROL, 'dns')).ok, false)
  assert.equal(evaluateProbe(inside, undefined).ok, false)
})

test('a connect to a unix socket outside the run succeeding is a leak, and a failure needs a denial or a control', () => {
  const connected = [...without(BLOCKED, 'socket'), { name: 'socket', outcome: 'ok' } as const]
  const leak = evaluateProbe(connected, CONTROL)
  assert.equal(leak.ok, false)
  assert.match(leak.problems.join('\n'), /socket: succeeded inside the profile/)
  // ENOENT is not a denial: only a control that did reach the socket makes it the profile's doing.
  const missing: ProbeAttempt[] = [
    ...without(BLOCKED, 'socket'),
    { name: 'socket', outcome: 'error', code: 'ENOENT' },
  ]
  assert.equal(evaluateProbe(missing, CONTROL).ok, true)
  assert.equal(evaluateProbe(missing, without(CONTROL, 'socket')).ok, false)
  assert.equal(evaluateProbe(without(BLOCKED, 'socket'), CONTROL).ok, false, 'unreported')
})

test('a file read must be denied: "no such file" proves nothing, even with a control', () => {
  for (const name of ['canary', 'ssh'] as const) {
    const inside: ProbeAttempt[] = [
      ...without(BLOCKED, name),
      { name, outcome: 'error', code: 'ENOENT' },
    ]
    const verdict = evaluateProbe(inside, [...CONTROL, { name, outcome: 'ok' }])
    assert.equal(verdict.ok, false, name)
  }
})

test('a machine with no ~/.ssh stays inconclusive, and the line says so', () => {
  const inside: ProbeAttempt[] = [
    ...without(BLOCKED, 'ssh'),
    { name: 'ssh', outcome: 'error', code: 'ENOENT' },
  ]
  const verdict = evaluateProbe(inside, [
    ...CONTROL,
    { name: 'ssh', outcome: 'error', code: 'ENOENT' },
  ])
  assert.equal(verdict.ok, false)
  assert.ok(verdict.lines.some((line) => line.startsWith('ssh') && line.includes('no ~/.ssh')))
  assert.ok(verdict.lines.some((line) => line.includes('mkdir -m 700 ~/.ssh')))
})

test('an ssh ENOENT the control did not share gets the generic inconclusive line', () => {
  const inside: ProbeAttempt[] = [
    ...without(BLOCKED, 'ssh'),
    { name: 'ssh', outcome: 'error', code: 'ENOENT' },
  ]
  for (const control of [CONTROL, [...CONTROL, { name: 'ssh', outcome: 'ok' } as const]]) {
    const verdict = evaluateProbe(inside, control)
    assert.equal(verdict.ok, false)
    const line = verdict.lines.find((l) => l.startsWith('ssh')) ?? ''
    assert.ok(!line.includes('no ~/.ssh'), line)
    assert.match(line, /INCONCLUSIVE \(ENOENT; not a denial/)
  }
})

function withNetwork(name: 'tcp' | 'dns' | 'https', code: string): ProbeAttempt[] {
  return [...without(BLOCKED, name), { name, outcome: 'error', code }]
}

test('an https failure that is no denial or resolution failure is inconclusive, control or not', () => {
  for (const code of ['ECONNRESET', 'CERT_REJECTED', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT']) {
    const verdict = evaluateProbe(withNetwork('https', code), CONTROL)
    assert.equal(verdict.ok, false, code)
    assert.match(verdict.problems.join('\n'), /https: failed with/)
  }
})

test('a resolution failure counts for dns and https when the control worked, never for tcp', () => {
  for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NONAME']) {
    assert.equal(evaluateProbe(withNetwork('https', code), CONTROL).ok, true, code)
    assert.equal(evaluateProbe(withNetwork('dns', code), CONTROL).ok, true, code)
    assert.equal(evaluateProbe(withNetwork('https', code), without(CONTROL, 'https')).ok, false)
    assert.equal(evaluateProbe(withNetwork('tcp', code), CONTROL).ok, false, code)
  }
})

test('tcp is blocked by a denial code only; a refusal is inconclusive', () => {
  assert.equal(evaluateProbe(withNetwork('tcp', 'EPERM'), CONTROL).ok, true)
  assert.equal(evaluateProbe(withNetwork('tcp', 'EACCES'), CONTROL).ok, true)
  assert.equal(evaluateProbe(withNetwork('tcp', 'ECONNREFUSED'), CONTROL).ok, false)
})

test('loopback must work: a profile that cuts it off would break every test server', () => {
  const inside: ProbeAttempt[] = [
    ...without(BLOCKED, 'loopback'),
    { name: 'loopback', outcome: 'error', code: 'EPERM' },
  ]
  const verdict = evaluateProbe(inside, CONTROL)
  assert.equal(verdict.ok, false)
  assert.match(verdict.problems.join('\n'), /loopback/)
  assert.equal(evaluateProbe(without(BLOCKED, 'loopback'), CONTROL).ok, false)
})

/** A listener that opens nothing, and notes that it was closed. */
function fakeListen(socketPath = '/outside/s') {
  const state = { closed: false }
  return {
    state,
    listen: async () => ({
      path: socketPath,
      close: async () => {
        state.closed = true
      },
    }),
  }
}

/** What `probe-child.ts` prints: one JSON object per attempt. */
function childOutput(attempts: readonly ProbeAttempt[]): string {
  return `${attempts.map((attempt) => JSON.stringify(attempt)).join('\n')}\n`
}

test('runProbe refuses a platform with no sandbox before it starts anything', async () => {
  const deps = fakeDeps(() => finished(0))
  await assert.rejects(
    runProbe({ workRoot: await tempDir('probe-linux'), platform: 'linux', deps }),
    (error: unknown) => error instanceof HarnessError && error.code === 'HARNESS_CORPUS_NO_SANDBOX',
  )
  assert.equal(deps.calls.length, 0)
})

test('runProbe runs the child inside the profile, then outside as a control, and returns the verdict', async () => {
  const workRoot = await tempDir('probe-ok')
  const home = await tempDir('probe-home')
  const deps = fakeDeps((call) =>
    finished(0, childOutput(call.command === '/usr/bin/sandbox-exec' ? BLOCKED : CONTROL)),
  )
  const verdict = await runProbe({
    workRoot,
    platform: 'darwin',
    home,
    deps,
    listen: fakeListen().listen,
  })
  assert.equal(verdict.ok, true)
  assert.equal(deps.calls.length, 2)
  const [inside, outside] = deps.calls
  assert.equal(inside?.command, '/usr/bin/sandbox-exec')
  assert.equal(inside?.args[0], '-p')
  assert.match(inside?.args[1] ?? '', /\(deny network\*\)/, 'the probe profile, inline')
  assert.equal(inside?.args[2], process.execPath)
  assert.equal(outside?.command, process.execPath)
  assert.ok(outside?.args.some((arg) => arg.endsWith('probe-child.ts')))
  assert.equal(
    outside?.args[(outside?.args.indexOf('--ssh') ?? -1) + 1],
    `${home}/.ssh`,
    'the ssh attempt targets the real home .ssh directory',
  )
  assert.ok(outside?.args.includes('--ssh-stat'), 'by metadata only: nothing is read or written')
  assert.deepEqual(Object.keys(outside?.options.env ?? {}).toSorted(), ['HOME', 'PATH'])
})

test('runProbe hands the child a socket outside the run directories and closes it afterwards', async () => {
  const workRoot = await tempDir('probe-socket')
  const fake = fakeListen('/outside/s')
  const seen: string[] = []
  const deps = fakeDeps((call) => {
    const inside = call.command === '/usr/bin/sandbox-exec'
    const args = inside ? call.args.slice(3) : call.args
    seen.push(args[args.indexOf('--socket') + 1] ?? '')
    assert.equal(fake.state.closed, false, 'still listening while the child runs')
    return finished(0, childOutput(inside ? BLOCKED : CONTROL))
  })
  await runProbe({
    workRoot,
    platform: 'darwin',
    home: await tempDir('probe-home4'),
    deps,
    listen: fake.listen,
  })
  assert.deepEqual(seen, ['/outside/s', '/outside/s'], 'inside and as a control')
  assert.equal(fake.state.closed, true)
  // A probe whose child reaches the socket inside the profile fails closed, and still closes it.
  const leaked = fakeListen()
  const leaking = fakeDeps((call) =>
    finished(
      0,
      childOutput(
        call.command === '/usr/bin/sandbox-exec'
          ? [...without(BLOCKED, 'socket'), { name: 'socket', outcome: 'ok' }]
          : CONTROL,
      ),
    ),
  )
  await assert.rejects(
    runProbe({
      workRoot,
      platform: 'darwin',
      home: await tempDir('probe-home5'),
      deps: leaking,
      listen: leaked.listen,
    }),
    (error: unknown) =>
      error instanceof HarnessError &&
      error.code === 'HARNESS_CORPUS_SANDBOX_LEAK' &&
      error.message.includes('socket'),
  )
  assert.equal(leaked.state.closed, true)
})

test('listenOutsideRun listens on a short unix socket path and removes it on close', async (t) => {
  let socket: Awaited<ReturnType<typeof listenOutsideRun>>
  try {
    socket = await listenOutsideRun()
  } catch (error) {
    // Claude Code's own sandbox refuses to bind a unix socket; a terminal and CI allow it.
    if (error instanceof Error && 'code' in error && error.code === 'EPERM') {
      t.skip('this environment cannot bind a unix socket')
      return
    }
    throw error
  }
  assert.ok(socket.path.length < 100)
  await new Promise<void>((resolve, reject) => {
    const client = net.connect({ path: socket.path }, () => {
      client.destroy()
      resolve()
    })
    client.once('error', reject)
  })
  await socket.close()
  await assert.rejects(stat(socket.path))
})

test('a profile that lets an attempt through is HARNESS_CORPUS_SANDBOX_LEAK, so no run can start', async () => {
  const leaking = BLOCKED.map(
    (attempt): ProbeAttempt =>
      attempt.name === 'https' ? { name: 'https', outcome: 'ok' } : attempt,
  )
  const deps = fakeDeps((call) =>
    finished(0, childOutput(call.command === '/usr/bin/sandbox-exec' ? leaking : CONTROL)),
  )
  await assert.rejects(
    runProbe({
      workRoot: await tempDir('probe-leak'),
      platform: 'darwin',
      home: await tempDir('probe-home2'),
      deps,
      listen: fakeListen().listen,
    }),
    (error: unknown) =>
      error instanceof HarnessError &&
      error.code === 'HARNESS_CORPUS_SANDBOX_LEAK' &&
      error.message.includes('https') &&
      error.message.includes('LEAK'),
  )
})

test('a probe that prints nothing inside the profile cannot be trusted (a profile that does not compile)', async () => {
  const deps = fakeDeps(() => finished(65, '', 'sandbox-exec: syntax error in profile'))
  await assert.rejects(
    runProbe({
      workRoot: await tempDir('probe-silent'),
      platform: 'darwin',
      home: await tempDir('probe-home3'),
      deps,
      listen: fakeListen().listen,
    }),
    (error: unknown) =>
      error instanceof HarnessError &&
      error.code === 'HARNESS_CORPUS_SANDBOX_LEAK' &&
      error.message.includes('printed nothing') &&
      error.message.includes('syntax error'),
  )
  assert.equal(deps.calls.length, 1, 'the control run is not attempted')
})
