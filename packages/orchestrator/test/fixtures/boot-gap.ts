// A worker of two projects at the `realm` tier in a process of its own, where nothing but the
// worker listens for an uncaught exception: what `realm.test.ts` runs to show that a late error of
// project a, thrown while b boots (slowly, or into a failure) or while b's failed files run, is
// heard by a's runtime and never kills the worker. Arguments: the project directory, `slow` or
// `fails` (what b's matcher table does, `table-b.mjs` in that directory) and the file the
// worker's events are written to.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { moduleRef } from '@provino/policy'
import type { ExpectTable, WorkerProject } from '@provino/types'
import { jobOf, realmEnvironmentRef, runJobs, runtimeConfig, runtimePolicy } from '../support.ts'

const [dir, mode, out] = process.argv.slice(2) as [string, 'slow' | 'fails', string]

const environment = realmEnvironmentRef()
const a: WorkerProject = {
  identity: 'a',
  config: runtimeConfig(dir, { name: 'a', environment }),
  provided: {},
}
const b: WorkerProject = {
  identity: 'b',
  config: runtimeConfig(dir, {
    name: 'b',
    environment,
    policy: runtimePolicy({
      expect: {
        matcherTable: moduleRef<() => ExpectTable>(
          pathToFileURL(join(dir, 'table-b.mjs')).href,
          'testTable',
        ),
      },
    }),
  }),
  provided: {},
}

// What a's test and b's table reach: a's test puts its releases here.
const shared: { release?: () => void; release2?: () => void } = {}
Reflect.set(globalThis, '__realm', shared)
const job = (project: WorkerProject, name: string) => jobOf(project, join(dir, name))
const jobs =
  mode === 'slow'
    ? [job(a, 'a1.test.js'), job(b, 'b1.test.js'), job(a, 'a2.test.js')]
    : [job(a, 'a1.test.js'), job(b, 'b1.test.js'), job(b, 'b2.test.js'), job(a, 'a2.test.js')]
const run = await runJobs({
  projects: [a, b],
  isolation: 'realm',
  trace: [],
  jobs,
  beforeJob: async (index) => {
    // Between b's failed files: a's second leftover throws before the next file is sent.
    if (mode === 'fails' && index === 2) {
      shared.release2?.()
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  },
})
writeFileSync(
  out,
  JSON.stringify({
    exit: run.exit,
    jobs: jobs.map((job) => ({ project: job.project, fileId: job.fileId })),
    events: run.events,
  }),
)
