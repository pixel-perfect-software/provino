// The bench container's definition is data, so what it must say is checked here: the toolchain it
// pins is the one mise.toml pins, it marks itself for the probe, it runs third-party code as an
// unprivileged user, and the files the probe needs refused are planted root-only. Nothing is built.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { CONTAINER_CANARY, CONTAINER_ENV } from '@provino/harness/corpus'
import { test } from 'provino'

const ROOT = new URL('../../../../', import.meta.url)

async function read(relative: string): Promise<string> {
  return readFile(fileURLToPath(new URL(relative, ROOT)), 'utf8')
}

function arg(containerfile: string, name: string): string | undefined {
  return new RegExp(`^ARG ${name}=(\\S+)`, 'm').exec(containerfile)?.[1]
}

test('the image pins the Node and pnpm that mise.toml pins', async () => {
  const [mise, containerfile] = await Promise.all([
    read('mise.toml'),
    read('packages/bench/container/Containerfile'),
  ])
  assert.equal(arg(containerfile, 'NODE_VERSION'), /node = '([^']+)'/.exec(mise)?.[1])
  assert.equal(arg(containerfile, 'PNPM_VERSION'), /pnpm = '([^']+)'/.exec(mise)?.[1])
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

test('the image installs and builds with the network, so a timed run needs none', async () => {
  const containerfile = await read('packages/bench/container/Containerfile')
  assert.match(containerfile, /pnpm install --frozen-lockfile/)
  assert.match(containerfile, /pnpm build/)
  assert.match(containerfile, /^ENV PROVINO_CORPUS_DIR=\/corpus$/m)
})

test('the build context leaves out the private plan, installed packages and secrets', async () => {
  const ignored = (await read('.dockerignore')).split('\n').map((line) => line.trim())
  for (const entry of ['docs', '**/node_modules', '.env*', 'packages/bench/.results']) {
    assert.ok(ignored.includes(entry), `.dockerignore lists ${entry}`)
  }
})
