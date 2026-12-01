import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { constants, Script } from 'node:vm'
import { describe, expect, it } from 'provino'
import { dependencyVersionOf as versionWith } from './package-version.ts'

/**
 * What the source passes: Node's own `import.meta.resolve`, which runs every resolve hook in the
 * thread on every supported Node. It comes from a module Node loads itself, since this file's
 * `import.meta.resolve` is the test loader's, which never meets a hook. (`require.resolve` is not
 * the same path: Node 22.15 does not run `module.registerHooks` resolve hooks for it, which the
 * test on 22.15 showed: MODULE_NOT_FOUND for a package only a hook serves.) Its `import()` is Node's
 * own too, since one written in this file would go through the test loader.
 */
const nativeImport = new Script('(specifier) => import(specifier)', {
  importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
}).runInThisContext() as (specifier: string) => Promise<never>
let native: ((specifier: string) => string) | undefined
async function nativeResolve(): Promise<(specifier: string) => string> {
  if (native !== undefined) return native
  const dir = mkdtempSync(join(tmpdir(), 'provino-native-resolve-'))
  try {
    const file = join(dir, 'resolve.mjs')
    writeFileSync(file, 'export const resolve = (specifier) => import.meta.resolve(specifier)\n')
    const loaded: { readonly resolve: (specifier: string) => string } = await nativeImport(
      pathToFileURL(file).href,
    )
    native = loaded.resolve
    return native
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** `dependencyVersionOf` with the two lookups the source writes as literals. */
const dependencyVersionOf = (name: string, resolve: (specifier: string) => string): string =>
  versionWith(name, { manifest: () => resolve(`${name}/package.json`), main: () => resolve(name) })

const NAME = 'provino-hooked-package'

/** A temp directory, removed by the returned call. */
function scratch(): { readonly dir: string; readonly remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'provino-hooked-'))
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) }
}

describe('dependencyVersionOf', () => {
  it('finds a package only a resolve hook serves, as under Yarn Plug’n’Play', async () => {
    const resolve = await nativeResolve()
    const { dir, remove } = scratch()
    mkdirSync(join(dir, NAME))
    writeFileSync(join(dir, NAME, 'package.json'), JSON.stringify({ name: NAME, version: '1.2.3' }))
    const hooks = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === `${NAME}/package.json`) {
          return { url: pathToFileURL(join(dir, NAME, 'package.json')).href, shortCircuit: true }
        }
        return nextResolve(specifier, context)
      },
    })
    try {
      expect(dependencyVersionOf(NAME, resolve)).toBe('1.2.3')
    } finally {
      hooks.deregister()
      remove()
    }
  })

  it('reads an installed package’s version, and is unknown for a manifest with none', async () => {
    const resolve = await nativeResolve()
    // The module Node loads for `resolve` sits in the temp dir, so the package is resolved from here.
    const here = registerHooks({
      resolve(specifier, context, nextResolve) {
        return nextResolve(specifier, { ...context, parentURL: import.meta.url })
      },
    })
    try {
      expect(dependencyVersionOf('oxc-resolver', resolve)).toMatch(/^\d+\.\d+\.\d+/)
    } finally {
      here.deregister()
    }
    const { dir, remove } = scratch()
    mkdirSync(join(dir, NAME))
    writeFileSync(join(dir, NAME, 'package.json'), JSON.stringify({ name: NAME }))
    const hooks = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === `${NAME}/package.json`) {
          return { url: pathToFileURL(join(dir, NAME, 'package.json')).href, shortCircuit: true }
        }
        return nextResolve(specifier, context)
      },
    })
    try {
      expect(dependencyVersionOf(NAME, resolve)).toBe('unknown')
    } finally {
      hooks.deregister()
      remove()
    }
  })

  it('rethrows the resolver’s error for a package that is not there', async () => {
    const resolve = await nativeResolve()
    expect(() => dependencyVersionOf('provino-no-such-package', resolve)).toThrow(
      expect.objectContaining({ code: expect.stringMatching(/MODULE_NOT_FOUND$/) }),
    )
  })

  it('reads the version through the main entry when the package does not export its package.json', async () => {
    const resolve = await nativeResolve()
    const { dir, remove } = scratch()
    const root = join(dir, 'node_modules', NAME)
    mkdirSync(join(root, 'lib', 'deep'), { recursive: true })
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: NAME, version: '4.5.6', exports: { '.': './lib/deep/index.js' } }),
    )
    writeFileSync(join(root, 'lib', 'deep', 'index.js'), 'export {}\n')
    // A `lib/package.json` that is some other package's must not be taken for the dependency's.
    writeFileSync(
      join(root, 'lib', 'package.json'),
      JSON.stringify({ name: 'other', version: '9.9.9' }),
    )
    // The temp dir is no module's neighbour: the hook resolves the package from inside it.
    const parentURL = pathToFileURL(join(dir, 'parent.js')).href
    const hooks = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === NAME || specifier.startsWith(`${NAME}/`)) {
          return nextResolve(specifier, { ...context, parentURL })
        }
        return nextResolve(specifier, context)
      },
    })
    try {
      expect(() => resolve(`${NAME}/package.json`)).toThrow(
        expect.objectContaining({ code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' }),
      )
      expect(dependencyVersionOf(NAME, resolve)).toBe('4.5.6')
    } finally {
      hooks.deregister()
      remove()
    }
  })
})
