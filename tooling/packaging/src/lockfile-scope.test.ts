import { describe, expect, test } from 'provino'
import { stringify } from 'yaml'
import { closureDecision, type ScopeFiles } from './lockfile-scope.ts'

interface World {
  /** The version of `a`, a dependency of packages/harness. */
  readonly a?: string
  /** The version of `b`, which `a` depends on. */
  readonly b?: string
  /** The version of `c`, a dependency of packages/core, which harness links. */
  readonly c?: string
  /** The version of `d`, a dependency of packages/bench, which harness doesn't reach. */
  readonly d?: string
  readonly lockfileVersion?: string
  readonly settings?: Record<string, unknown>
  readonly workspace?: string
}

const SELF_INSTALL = {
  lockfileVersion: '9.0',
  importers: { '.': { configDependencies: {} } },
  packages: {},
  snapshots: {},
}

function files(world: World = {}): ScopeFiles {
  const { a = '1.0.0', b = '1.0.0', c = '1.0.0', d = '1.0.0' } = world
  const entry = (name: string, version: string) => ({
    [`${name}@${version}`]: { resolution: { integrity: `sha512-${name}${version}` } },
  })
  const lock = {
    lockfileVersion: world.lockfileVersion ?? '9.0',
    settings: world.settings ?? { autoInstallPeers: true },
    catalogs: { default: { a: { specifier: a, version: a } } },
    importers: {
      '.': { devDependencies: { z: { specifier: 'catalog:', version: '1.0.0' } } },
      'packages/harness': {
        dependencies: { '@x/core': { specifier: 'workspace:*', version: 'link:../core' } },
        devDependencies: { a: { specifier: 'catalog:', version: a } },
      },
      'packages/core': { dependencies: { c: { specifier: 'catalog:', version: c } } },
      'packages/bench': { devDependencies: { d: { specifier: 'catalog:', version: d } } },
    },
    packages: {
      ...entry('a', a),
      ...entry('b', b),
      ...entry('c', c),
      ...entry('d', d),
      ...entry('z', '1.0.0'),
    },
    snapshots: {
      [`a@${a}`]: { dependencies: { b } },
      [`b@${b}`]: {},
      [`c@${c}`]: {},
      [`d@${d}`]: {},
      'z@1.0.0': {},
    },
  }
  return {
    lockfile: `${stringify(SELF_INSTALL)}---\n${stringify(lock)}`.replace(/^/, '---\n'),
    workspace: world.workspace ?? 'packages:\n  - packages/*\ncatalog:\n  a: 1.0.0\n',
  }
}

const ROOTS = ['packages/harness']
const decide = (head: World, base: World = {}) => closureDecision(files(base), files(head), ROOTS)

describe('closureDecision', () => {
  test('files that did not change skip, without reading them', () => {
    const same: ScopeFiles = { lockfile: 'not: [yaml', workspace: '{' }
    expect(closureDecision(same, same, ROOTS).run).toBe(false)
  })

  test('a lockfile that moved only outside the closure skips', () => {
    expect(decide({ d: '2.0.0' }).run).toBe(false)
  })

  test('a lockfile that only reorders its keys skips', () => {
    const base = files()
    const reordered = { ...base, lockfile: `${base.lockfile}\n` }
    expect(closureDecision(base, reordered, ROOTS).run).toBe(false)
  })

  test('a direct dependency that moved runs', () => {
    expect(decide({ a: '1.1.0' }).run).toBe(true)
  })

  test('a transitive dependency that moved runs', () => {
    expect(decide({ b: '1.0.1' }).run).toBe(true)
  })

  test('a dependency of a linked workspace package that moved runs', () => {
    expect(decide({ c: '2.0.0' }).run).toBe(true)
  })

  test('a top-level lockfile setting that changed runs', () => {
    expect(decide({ settings: { autoInstallPeers: false } }).run).toBe(true)
  })

  test('a workspace file change outside its catalogs runs, one inside them skips', () => {
    expect(
      decide({
        workspace: 'packages:\n  - packages/*\nignoreWorkspaceCycles: true\ncatalog:\n  a: 1.0.0\n',
      }).run,
    ).toBe(true)
    expect(
      decide({ workspace: 'packages:\n  - packages/*\ncatalog:\n  a: 1.0.0\n  d: 2.0.0\n' }).run,
    ).toBe(false)
  })

  test('fails closed on a lockfile it cannot read', () => {
    const base = files()
    for (const lockfile of ['importers: [', '', 'a: 1\n---\nb: 2\n']) {
      const decision = closureDecision(base, { ...base, lockfile }, ROOTS)
      expect(decision.run).toBe(true)
      expect(decision.reason).toContain('could not compare')
    }
  })

  test('fails closed on a lockfile version it was not written for', () => {
    expect(decide({ lockfileVersion: '10.0' }).run).toBe(true)
  })

  test('fails closed on an importer the lockfile lacks', () => {
    expect(
      closureDecision(files(), { ...files(), workspace: 'x: 1\n' }, ['packages/gone']).run,
    ).toBe(true)
  })

  test('fails closed on a workspace file that does not parse', () => {
    expect(closureDecision(files(), { ...files(), workspace: 'a: [' }, ROOTS).run).toBe(true)
  })
})
