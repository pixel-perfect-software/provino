// Which stack frames are Provino's own under `ModulePolicy.stackRunnerFrames: 'hide'`: an
// install's packages wherever the package manager put them, and this checkout's package sources
// and builds, never a project, test or fixture that sits under `packages/` or beside an install.
import { join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'provino'
import { checkoutPackagesOf, isRunnerFile, runnerFileIn } from './runner-files.ts'

const CHECKOUT = join(sep, 'work', 'provino')
const PACKAGES = join(CHECKOUT, 'packages') + sep

describe('checkoutPackagesOf', () => {
  it('reads the packages directory off a package source or build', () => {
    expect(checkoutPackagesOf(join(PACKAGES, 'orchestrator', 'src', 'worker', 'x.ts'))).toBe(
      PACKAGES,
    )
    expect(checkoutPackagesOf(join(PACKAGES, 'provino', 'dist', 'worker', 'main.js'))).toBe(
      PACKAGES,
    )
  })

  it('is null for an install, even one under a project’s own packages directory', () => {
    const app = join(sep, 'repo', 'packages', 'app')
    expect(checkoutPackagesOf(join(app, 'node_modules', 'provino', 'dist', 'main.js'))).toBe(null)
    expect(
      checkoutPackagesOf(
        join(app, 'node_modules', '.pnpm', 'p@1', 'node_modules', 'provino', 'dist', 'main.js'),
      ),
    ).toBe(null)
  })

  it('is this checkout’s packages directory for this module', () => {
    const self = fileURLToPath(import.meta.url)
    expect(checkoutPackagesOf(self)).toBe(
      self.slice(0, self.indexOf(`${sep}orchestrator${sep}`) + 1),
    )
  })
})

describe('runnerFileIn', () => {
  const isRunner = runnerFileIn(PACKAGES)

  it('takes a package source or build of the checkout, as a path or a file: URL', () => {
    const source = join(PACKAGES, 'core', 'src', 'executor', 'user-call.ts')
    expect(isRunner(source)).toBe(true)
    expect(isRunner(pathToFileURL(source).href)).toBe(true)
    expect(isRunner(join(PACKAGES, 'provino', 'dist', 'shared.js'))).toBe(true)
  })

  it('takes an installed provino or @provino package, pnpm’s store layout included', () => {
    const app = join(sep, 'app', 'node_modules')
    expect(isRunner(join(app, 'provino', 'dist', 'shared.js'))).toBe(true)
    expect(isRunner(join(app, '@provino', 'dialect-jest', 'dist', 'runtime', 'index.js'))).toBe(
      true,
    )
    expect(
      isRunner(join(app, '.pnpm', 'provino@0.1.0', 'node_modules', 'provino', 'dist', 'a.js')),
    ).toBe(true)
  })

  it('leaves a project, a fixture, a test and other packages alone', () => {
    expect(isRunner(join(PACKAGES, 'harness', 'fixtures', 'cli', 'x', 'a.test.ts'))).toBe(false)
    expect(isRunner(join(PACKAGES, 'provino', '.work', 'project', 'a.test.ts'))).toBe(false)
    expect(isRunner(join(PACKAGES, 'core', 'test', 'a.test.ts'))).toBe(false)
    expect(isRunner(join(sep, 'app', 'node_modules', 'jest-circus', 'build', 'run.js'))).toBe(false)
    expect(isRunner(join(sep, 'app', 'node_modules', 'provino-plugin', 'index.js'))).toBe(false)
    expect(isRunner(join(sep, 'app', 'src', 'app.ts'))).toBe(false)
    expect(isRunner('node:internal/timers')).toBe(false)
  })

  it('with no checkout, takes only an install', () => {
    const installOnly = runnerFileIn(null)
    expect(installOnly(join(PACKAGES, 'core', 'src', 'a.ts'))).toBe(false)
    expect(installOnly(join(sep, 'app', 'node_modules', 'provino', 'dist', 'a.js'))).toBe(true)
  })
})

it('isRunnerFile takes this module, which is Provino’s own', () => {
  expect(isRunnerFile(fileURLToPath(import.meta.url))).toBe(true)
})
