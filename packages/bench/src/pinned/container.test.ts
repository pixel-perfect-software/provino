// The bench container's definition is data, so what it must say is checked here: the toolchain it
// pins is the one mise.toml pins, it marks itself for the probe, it runs third-party code as an
// unprivileged user, and the files the probe needs refused are planted root-only. Nothing is built.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { CONTAINER_CANARY, CONTAINER_ENV } from '@provino/harness'
import { test } from 'provino'

const ROOT = new URL('../../../../', import.meta.url)

async function read(relative: string): Promise<string> {
  return readFile(fileURLToPath(new URL(relative, ROOT)), 'utf8')
}

function arg(containerfile: string, name: string): string | undefined {
  return new RegExp(`^ARG ${name}=(\\S+)`, 'm').exec(containerfile)?.[1]
}

test('the image pins the Node, pnpm and Corepack that mise.toml pins', async () => {
  const [mise, containerfile] = await Promise.all([
    read('mise.toml'),
    read('packages/bench/container/Containerfile'),
  ])
  assert.equal(arg(containerfile, 'NODE_VERSION'), /node = '([^']+)'/.exec(mise)?.[1])
  assert.equal(arg(containerfile, 'PNPM_VERSION'), /pnpm = '([^']+)'/.exec(mise)?.[1])
  assert.equal(arg(containerfile, 'COREPACK_VERSION'), /"npm:corepack" = '([^']+)'/.exec(mise)?.[1])
  assert.match(containerfile, /^FROM node:\$\{NODE_VERSION\}-/m)
})

test('the image marks itself for the probe, runs unprivileged, and plants the files the probe needs refused', async () => {
  const containerfile = await read('packages/bench/container/Containerfile')
  assert.match(containerfile, new RegExp(`^ENV ${CONTAINER_ENV}=1$`, 'm'))
  const lastUser = [...containerfile.matchAll(/^USER (\S+)/gm)].at(-1)?.[1]
  assert.equal(lastUser, 'node', 'the final user must not be root')
  const canaryDir = CONTAINER_CANARY.slice(0, CONTAINER_CANARY.lastIndexOf('/'))
  assert.ok(
    containerfile.includes(CONTAINER_CANARY),
    'the canary file is planted where the probe reads it',
  )
  assert.match(containerfile, new RegExp(`chmod 0700 ${canaryDir}`))
  assert.ok(containerfile.includes('/home/node/.ssh/provino-probe-canary'))
  assert.match(containerfile, /chmod 0700 [^\n]*\/home\/node\/\.ssh/)
})

test('the image points the corpus at its volume', async () => {
  const containerfile = await read('packages/bench/container/Containerfile')
  assert.match(containerfile, /^ENV PROVINO_CORPUS_DIR=\/corpus$/m)
})

// Docker's rule for a .dockerignore entry, enough of it for ours: `**/` is any directories, `*` is
// within a segment, and an entry that matches a directory leaves out everything under it.
function ignoreRegExp(entry: string): RegExp {
  const body = entry
    .replaceAll(/[.+^$()|[\]{}?]/g, '\\$&')
    .replaceAll('**/', '\0')
    .replaceAll('*', '[^/]*')
    .replaceAll('\0', '(?:.*/)?')
  return new RegExp(`^${body}(?:/.*)?$`)
}

test('the build context leaves out the private plan, installed packages and secrets, and no tracked file', async () => {
  const entries = (await read('.dockerignore'))
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
  const patterns = entries.map((entry) => [entry, ignoreRegExp(entry)] as const)
  for (const name of [
    'docs/plan/PLAN.md',
    'node_modules/x/index.js',
    'packages/a/node_modules/x',
    '.env.local',
  ]) {
    assert.ok(
      patterns.some(([, pattern]) => pattern.test(name)),
      `${name} is left out of the context`,
    )
  }
  // The image copies .git, so a tracked file missing from the tree is a dirty tree, which a pinned
  // run refuses.
  const tracked = execFileSync('git', ['ls-files', '-z'], {
    cwd: fileURLToPath(ROOT),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter((path) => path !== '')
  assert.ok(tracked.length > 100, 'git ls-files lists the repository')
  for (const path of tracked) {
    const hit = patterns.find(([, pattern]) => pattern.test(path))
    assert.equal(
      hit?.[0],
      undefined,
      `${path} is tracked but .dockerignore leaves it out (${hit?.[0]})`,
    )
  }
})

test('Corepack and pnpm come without npm: a checksummed release, then pnpm through Corepack', async () => {
  const containerfile = await read('packages/bench/container/Containerfile')
  assert.match(arg(containerfile, 'COREPACK_SHA256') ?? '', /^[0-9a-f]{64}$/)
  assert.match(containerfile, /sha256sum -c/)
  assert.match(containerfile, /corepack prepare pnpm@\$\{PNPM_VERSION\}/)
  const commands = containerfile
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n')
  assert.doesNotMatch(commands, /\b(npm|npx|yarn)\b/, 'the org rule: never npm, npx or yarn')
})

test('dependencies install before the source is copied, and CI=1 is for the build only', async () => {
  const containerfile = await read('packages/bench/container/Containerfile')
  const fetch = containerfile.indexOf('RUN pnpm fetch')
  const copyAll = containerfile.indexOf('COPY --chown=node:node . /work')
  const install = containerfile.indexOf('pnpm install --frozen-lockfile --offline')
  assert.ok(fetch > 0 && fetch < copyAll && copyAll < install, 'fetch, then COPY ., then install')
  assert.doesNotMatch(containerfile, /^ENV CI=/m)
  assert.match(containerfile, /CI=1 pnpm install[^\n]*\\\n[^\n]*CI=1 pnpm build/)
})
