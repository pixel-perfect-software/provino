import assert from 'node:assert/strict'
import { moduleRef, neutralPolicy, serializePolicy } from '@provino/policy'
import type { SerializedProjectConfig } from '@provino/types'
import { describe, it } from 'provino'
import { WorkerError } from '../../errors.ts'
import { parseProjectConfig } from './config.ts'

const valid: SerializedProjectConfig = {
  name: 'p',
  rootDir: '/root',
  ci: false,
  seed: 0,
  policy: serializePolicy(neutralPolicy),
  environment: { module: '/env.ts', export: 'env', options: { a: 1 } },
  globals: moduleRef('/globals.ts', 'factory'),
  moduleScope: null,
  setupFiles: ['/setup.ts'],
  setupFilesAfterEnv: [],
  loader: {
    hoist: null,
    moduleScope: [],
    extensions: ['.ts'],
    conditions: ['node'],
    tsconfig: 'auto',
    mappers: [],
    typescript: 'oxc',
  },
}

/** A config with `path` (a dotted key) replaced by `value`; `undefined` deletes the key. */
function with_(path: string, value: unknown): unknown {
  const copy: Record<string, unknown> = { ...structuredClone(valid) }
  const keys = path.split('.')
  let target = copy
  for (const key of keys.slice(0, -1)) target = target[key] as Record<string, unknown>
  const last = keys.at(-1) as string
  if (value === undefined) delete target[last]
  else target[last] = value
  return copy
}

describe('parseProjectConfig', () => {
  it('returns a valid config’s pieces as they are', () => {
    const parsed = parseProjectConfig(structuredClone(valid))
    assert.deepEqual(parsed, valid)
  })

  it('accepts any number as the seed: Jest takes a fraction (cli/randomize-seed-fraction)', () => {
    assert.equal(parseProjectConfig(with_('seed', 1.5)).seed, 1.5)
    assert.equal(parseProjectConfig(with_('seed', -7)).seed, -7)
    assert.ok(Number.isNaN(parseProjectConfig(with_('seed', Number.NaN)).seed))
    assert.throws(() => parseProjectConfig(with_('seed', '1')), { code: 'ORCH_BAD_CONFIG' })
  })

  it("keeps a transform rule's checksMockFactories when true, drops an absent one, refuses a non-boolean", () => {
    const rule = (extra: Record<string, unknown>) =>
      with_('loader.transform', {
        rules: [
          { pattern: 'x', transformer: moduleRef('/t.cjs', 'default'), options: null, ...extra },
        ],
        ignorePatterns: [],
        config: {},
        hoistedMarkers: [],
      })
    const checked = parseProjectConfig(rule({ checksMockFactories: true }))
    assert.equal(checked.loader.transform?.rules[0]?.checksMockFactories, true)
    const unchecked = parseProjectConfig(rule({}))
    assert.equal('checksMockFactories' in (unchecked.loader.transform?.rules[0] ?? {}), false)
    assert.throws(() => parseProjectConfig(rule({ checksMockFactories: 'yes' })), {
      code: 'ORCH_BAD_CONFIG',
    })
  })

  it('accepts no globals, and a tsconfig of false or a path', () => {
    assert.equal(parseProjectConfig(with_('globals', null)).globals, null)
    assert.equal(parseProjectConfig(with_('loader.tsconfig', false)).loader.tsconfig, false)
    assert.equal(parseProjectConfig(with_('loader.tsconfig', '/t.json')).loader.tsconfig, '/t.json')
  })

  it('carries loader.define as strings, and refuses a value that is not one', () => {
    const define = { 'import.meta.env.DEV': 'true', __V__: '"1"' }
    assert.deepEqual(parseProjectConfig(with_('loader.define', define)).loader.define, define)
    assert.equal('define' in parseProjectConfig(valid).loader, false)
    assert.throws(() => parseProjectConfig(with_('loader.define', { X: true })), {
      code: 'ORCH_BAD_CONFIG',
    })
  })

  it('throws ORCH_BAD_CONFIG naming the key, for each piece that is missing or the wrong kind', () => {
    const cases: ReadonlyArray<readonly [string, unknown]> = [
      ['name', 3],
      ['rootDir', undefined],
      ['ci', 'false'],
      ['policy', []],
      ['policy.core', undefined],
      ['policy.expect', 'x'],
      ['environment', null],
      ['environment.module', undefined],
      ['environment.export', 1],
      ['environment.options', []],
      ['environment.resolverOptions', 'x'],
      ['globals', { module: 'x' }],
      ['globals', undefined],
      ['setupFiles', 'a'],
      ['setupFiles', ['a', 2]],
      ['setupFilesAfterEnv', undefined],
      ['loader', 'x'],
      ['loader.extensions', undefined],
      ['loader.conditions', [1]],
      ['loader.tsconfig', true],
      ['loader.mappers', {}],
      ['loader.typescript', 'tsc'],
      // Refs cross to the worker already resolved; a bare package specifier can't be resolved
      // from here.
      ['environment.module', '@provino/env-node'],
      ['environment.module', './env.ts'],
      ['globals.module', '@provino/dialect-jest/internal/runtime'],
      ['globals.module', 'globals.ts'],
    ]
    for (const [path, value] of cases) {
      assert.throws(
        () => parseProjectConfig(with_(path, value)),
        (error: unknown) =>
          error instanceof WorkerError &&
          error.code === 'ORCH_BAD_CONFIG' &&
          error.message.includes(path.split('.').slice(0, 2).join('.')),
        path,
      )
    }
  })

  it("keeps the environment's resolverOptions, and leaves the key out when there are none", () => {
    const parsed = parseProjectConfig(with_('environment.resolverOptions', { jsdom: { url: 'x' } }))
    assert.deepEqual(parsed.environment.resolverOptions, { jsdom: { url: 'x' } })
    assert.equal('resolverOptions' in parseProjectConfig(valid).environment, false)
  })

  it('accepts an absolute path or an absolute URL for the environment and the globals', () => {
    const modules = [
      '/abs/env.ts',
      'file:///abs/env.ts',
      'data:text/javascript,export const env = 1',
      'node:fs',
    ]
    for (const module of modules) {
      const parsed = parseProjectConfig(with_('globals', { module, export: 'factory' }))
      assert.equal(parsed.globals?.module, module)
      assert.equal(
        parseProjectConfig(with_('environment.module', module)).environment.module,
        module,
      )
    }
  })

  it('takes the hoist policy by value and the per-module bindings as names and a ref (B13c)', () => {
    const hoist = {
      id: 'h',
      objects: [],
      hoistCalls: { mock: 'any' },
      hoistValues: [],
      rewriteImportArg: [],
      chainable: true,
      placement: 'enclosing-block',
      topLevelGuards: [],
      factoryReferences: {
        allowGlobals: new Set(['Math']),
        allowPattern: /^mock/i,
        hoistPureConsts: true,
      },
      runnerModules: [],
      reExports: 'in-order',
      rewrittenCalls: 'detached',
      messages: {},
    }
    const parsed = parseProjectConfig(
      with_('loader', { ...valid.loader, hoist, moduleScope: ['jest'] }),
    )
    assert.deepEqual(parsed.loader.hoist, hoist)
    assert.deepEqual(parsed.loader.moduleScope, ['jest'])
    const scope = moduleRef('file:///dialect/runtime.ts', 'scope')
    assert.deepEqual(parseProjectConfig(with_('moduleScope', scope)).moduleScope, scope)
    for (const [path, value] of [
      ['loader.hoist', undefined],
      ['loader.hoist', 'jest'],
      ['loader.hoist', { ...hoist, id: 1 }],
      ['loader.hoist', { ...hoist, hoistCalls: undefined }],
      ['loader.moduleScope', undefined],
      ['loader.moduleScope', ['jest', 1]],
      ['moduleScope', undefined],
      ['moduleScope', { module: '/x.ts' }],
      ['moduleScope', moduleRef('@provino/dialect-jest/internal/runtime', 'scope')],
      ['moduleScope', moduleRef('./runtime.ts', 'scope')],
    ] as const) {
      assert.throws(
        () => parseProjectConfig(with_(path, value)),
        (error: unknown) =>
          error instanceof WorkerError &&
          error.code === 'ORCH_BAD_CONFIG' &&
          error.message.includes(path),
        `${path}: ${String(value)}`,
      )
    }
  })

  it('says why a bare specifier is refused: the coordinator resolves it', () => {
    assert.throws(() => parseProjectConfig(with_('environment.module', '@provino/env-node')), {
      code: 'ORCH_BAD_CONFIG',
      message: /environment\.module must be an absolute path or URL.*coordinator resolves/,
    })
  })

  describe('the policy’s behaviour refs are absolute (D21)', () => {
    const behaviours = import.meta.resolve('@provino/policy/behaviours')

    it('accepts the neutral policy, whose own refs are file: URLs', () => {
      for (const ref of [
        valid.policy.core.formatEachTitle,
        valid.policy.snapshot.key,
        valid.policy.orchestrator.environmentConditions,
      ]) {
        assert.equal(ref.module, behaviours)
      }
      assert.deepEqual(parseProjectConfig(structuredClone(valid)).policy, valid.policy)
    })

    it('throws ORCH_BAD_CONFIG naming the key path, for a bare specifier or a relative path', () => {
      const cases: ReadonlyArray<readonly [key: string, module: string]> = [
        ['policy.core.formatEachTitle', '@provino/policy/behaviours'],
        ['policy.snapshot.key', '@provino/policy/behaviours'],
        ['policy.orchestrator.environmentConditions', './conditions.ts'],
        ['policy.core.formatEachTitle', 'behaviours.ts'],
      ]
      for (const [key, module] of cases) {
        assert.throws(
          () => parseProjectConfig(with_(key, moduleRef(module, 'x'))),
          (error: unknown) =>
            error instanceof WorkerError &&
            error.code === 'ORCH_BAD_CONFIG' &&
            error.message.includes(`${key}.module must be an absolute path or URL`),
          `${key} = ${module}`,
        )
      }
    })

    it('accepts an absolute path or a URL for a behaviour ref', () => {
      for (const module of ['/abs/behaviours.ts', 'file:///abs/behaviours.ts', 'node:path']) {
        const parsed = parseProjectConfig(with_('policy.snapshot.key', moduleRef(module, 'x')))
        assert.equal(parsed.policy.snapshot.key.module, module)
      }
    })

    it('wants the snapshot serializers to be absolute paths, and names the one that is not', () => {
      assert.deepEqual(
        parseProjectConfig(with_('policy.snapshot.serializers', ['/abs/a.js', '/abs/b.js'])).policy
          .snapshot.serializers,
        ['/abs/a.js', '/abs/b.js'],
      )
      assert.throws(
        () =>
          parseProjectConfig(
            with_('policy.snapshot.serializers', ['/abs/a.js', 'jest-serializer-vue']),
          ),
        {
          code: 'ORCH_BAD_CONFIG',
          message: /policy\.snapshot\.serializers\[1\] must be an absolute path/,
        },
      )
    })

    it('finds a ref wherever it is nested, in an array too, and names it', () => {
      const nested = { list: [moduleRef('/ok.ts', 'a'), { deeper: moduleRef('bare', 'b') }] }
      assert.throws(() => parseProjectConfig(with_('policy.core.extra', nested)), {
        code: 'ORCH_BAD_CONFIG',
        message: /policy\.core\.extra\.list\[1\]\.deeper\.module must be an absolute path/,
      })
    })

    it('does not loop on a policy that refers to itself', () => {
      const cyclic: Record<string, unknown> = { ref: moduleRef('/ok.ts', 'a') }
      cyclic.self = cyclic
      assert.doesNotThrow(() => parseProjectConfig(with_('policy.core.extra', cyclic)))
    })
  })

  describe('paths are absolute', () => {
    // Refs cross to the worker already resolved (D21): a relative path would resolve against the
    // worker's own working directory, which is not the project's.
    const cases: ReadonlyArray<readonly [key: string, config: () => unknown]> = [
      ['rootDir', () => with_('rootDir', 'project')],
      ['rootDir', () => with_('rootDir', './project')],
      ['setupFiles[1]', () => with_('setupFiles', ['/ok.ts', './setup.ts'])],
      ['setupFiles[0]', () => with_('setupFiles', ['setup.ts'])],
      ['setupFilesAfterEnv[0]', () => with_('setupFilesAfterEnv', ['../setup.ts'])],
      ['setupFilesAfterEnv[1]', () => with_('setupFilesAfterEnv', ['/ok.ts', 'setup.ts'])],
      ['loader.tsconfig', () => with_('loader.tsconfig', './tsconfig.json')],
      ['loader.tsconfig', () => with_('loader.tsconfig', 'tsconfig.json')],
      [
        'loader.fallbackPackages["foo"]',
        () => with_('loader.fallbackPackages', { foo: 'packages/foo' }),
      ],
      [
        'loader.manualMocks["pkg/entry"]',
        () => with_('loader.manualMocks', { 'pkg/entry': 'src/__mocks__/pkg/entry.ts' }),
      ],
      [
        'loader.mappers[0].factory.module',
        () => with_('loader.mappers', [{ factory: moduleRef('./mapper.ts', 'm'), options: null }]),
      ],
      [
        'loader.mappers[1].factory.module',
        () =>
          with_('loader.mappers', [
            { factory: moduleRef('/mapper.ts', 'm'), options: null },
            { factory: moduleRef('@scope/mapper', 'm'), options: null },
          ]),
      ],
    ]

    it('throws ORCH_BAD_CONFIG naming the key, for a relative path or a bare specifier', () => {
      for (const [key, config] of cases) {
        assert.throws(
          () => parseProjectConfig(config()),
          (error: unknown) =>
            error instanceof WorkerError &&
            error.code === 'ORCH_BAD_CONFIG' &&
            error.message.includes(`${key} must be an absolute path`),
          key,
        )
      }
    })

    it('accepts absolute paths in all of them, the keyword tsconfig and a mapper factory URL', () => {
      const parsed = parseProjectConfig(
        with_('loader.mappers', [
          { factory: moduleRef('file:///abs/mapper.ts', 'm'), options: null },
          { factory: moduleRef('/abs/mapper.ts', 'm'), options: null },
        ]),
      )
      assert.deepEqual(
        parsed.loader.mappers.map((mapper) => mapper.factory.module),
        ['file:///abs/mapper.ts', '/abs/mapper.ts'],
      )
      const absolute = parseProjectConfig({
        ...structuredClone(valid),
        rootDir: '/abs/root',
        setupFiles: ['/abs/a.ts', '/abs/b.ts'],
        setupFilesAfterEnv: ['/abs/c.ts'],
        loader: { ...valid.loader, tsconfig: '/abs/tsconfig.json' },
      })
      assert.equal(absolute.rootDir, '/abs/root')
      assert.deepEqual(absolute.setupFiles, ['/abs/a.ts', '/abs/b.ts'])
      assert.deepEqual(absolute.setupFilesAfterEnv, ['/abs/c.ts'])
      assert.equal(absolute.loader.tsconfig, '/abs/tsconfig.json')
      assert.equal(parseProjectConfig(with_('loader.tsconfig', 'auto')).loader.tsconfig, 'auto')
      const packages = { foo: '/abs/packages/foo', '@scope/bar': '/abs/packages/bar' }
      assert.deepEqual(
        parseProjectConfig(with_('loader.fallbackPackages', packages)).loader.fallbackPackages,
        packages,
      )
      assert.throws(() => parseProjectConfig(with_('loader.fallbackPackages', ['/abs'])), {
        code: 'ORCH_BAD_CONFIG',
      })
      const mocks = { 'pkg/entry': '/abs/src/__mocks__/pkg/entry.ts' }
      assert.deepEqual(
        parseProjectConfig(with_('loader.manualMocks', mocks)).loader.manualMocks,
        mocks,
      )
      assert.deepEqual(parseProjectConfig(with_('loader.manualMocks', {})).loader.manualMocks, {})
    })
  })

  describe('loader.mappers', () => {
    const factory = moduleRef('/mapper.ts', 'aliasMapper')

    it('accepts mappers with a factory ref and options, in order', () => {
      const mappers = [
        { factory, options: { from: 'a', to: 'b' } },
        { factory, options: null },
      ]
      assert.deepEqual(parseProjectConfig(with_('loader.mappers', mappers)).loader.mappers, mappers)
    })

    it('throws ORCH_BAD_CONFIG naming the element that is malformed', () => {
      const good = { factory, options: null }
      const cases: ReadonlyArray<readonly [path: string, mappers: readonly unknown[]]> = [
        ['loader.mappers[0]', [3]],
        ['loader.mappers[0]', [null]],
        ['loader.mappers[0]', [[]]],
        ['loader.mappers[0].factory', [{ options: null }]],
        ['loader.mappers[0].factory', [{ factory: '/mapper.ts', options: null }]],
        ['loader.mappers[0].factory', [{ factory: { module: '/mapper.ts' }, options: null }]],
        ['loader.mappers[0].options', [{ factory }]],
        // The message says which element, not only that one is wrong.
        ['loader.mappers[1]', [good, 3]],
        ['loader.mappers[2].options', [good, good, { factory }]],
      ]
      for (const [path, mappers] of cases) {
        assert.throws(
          () => parseProjectConfig(with_('loader.mappers', mappers)),
          (error: unknown) =>
            error instanceof WorkerError &&
            error.code === 'ORCH_BAD_CONFIG' &&
            error.message.includes(path),
          path,
        )
      }
    })
  })

  it('keeps the changed-file coverage lists an -o run sends (B23c Phase 6), and none otherwise', () => {
    const coverage = {
      provider: 'istanbul',
      globalRoot: '/root',
      projectRoot: '/root',
      include: [],
      includeRoot: false,
      force: [],
      testFiles: [],
      testRegex: [],
      testIgnorePatterns: [],
      excludePatterns: [],
      excludePaths: [],
    }
    const plain = parseProjectConfig({ ...structuredClone(valid), coverage })
    assert.equal('changedFiles' in (plain.coverage ?? {}), false)
    const changed = parseProjectConfig({
      ...structuredClone(valid),
      coverage: {
        ...coverage,
        changedFiles: ['/root/a.ts'],
        sourcesRelatedToTestsInChangedFiles: ['/root/b.ts'],
      },
    })
    assert.deepEqual(changed.coverage?.changedFiles, ['/root/a.ts'])
    assert.deepEqual(changed.coverage?.sourcesRelatedToTestsInChangedFiles, ['/root/b.ts'])
    assert.equal('excludeGlobs' in (plain.coverage ?? {}), false)
    const globbed = parseProjectConfig({
      ...structuredClone(valid),
      coverage: { ...coverage, excludeGlobs: ['src/gen/**'] },
    })
    assert.deepEqual(globbed.coverage?.excludeGlobs, ['src/gen/**'])
    assert.throws(
      () =>
        parseProjectConfig({
          ...structuredClone(valid),
          coverage: { ...coverage, excludeGlobs: [1] },
        }),
      { code: 'ORCH_BAD_CONFIG' },
    )
    assert.throws(
      () =>
        parseProjectConfig({
          ...structuredClone(valid),
          coverage: { ...coverage, changedFiles: ['a.ts'] },
        }),
      { code: 'ORCH_BAD_CONFIG' },
    )
  })

  it('rejects a config that is not an object', () => {
    for (const value of [undefined, null, 'config', 3, []]) {
      assert.throws(() => parseProjectConfig(value), { code: 'ORCH_BAD_CONFIG' })
    }
  })
})
