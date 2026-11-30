import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'provino'
import { packageVersionOf } from './package-version.ts'

/**
 * Node's own resolution, which runs every resolve hook in the thread. (This file's `import.meta.resolve`
 * is the test loader's, which never meets a hook; the source passes its own, which Node runs.)
 */
const nodeResolve = (specifier: string): string =>
  pathToFileURL(createRequire(import.meta.url).resolve(specifier)).href

/**
 * A package that no `node_modules` directory holds and only a resolve hook finds, as Yarn's
 * Plug'n'Play serves every package: Node's built-in resolution alone can't see it.
 */
function hookedPackage(manifest: object): { readonly name: string; [Symbol.dispose](): void } {
  const dir = mkdtempSync(join(tmpdir(), 'provino-hooked-'))
  const name = 'provino-hooked-package'
  mkdirSync(join(dir, name))
  writeFileSync(join(dir, name, 'package.json'), JSON.stringify(manifest))
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === `${name}/package.json`) {
        return { url: pathToFileURL(join(dir, name, 'package.json')).href, shortCircuit: true }
      }
      return nextResolve(specifier, context)
    },
  })
  return {
    name,
    [Symbol.dispose]() {
      hooks.deregister()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

describe('packageVersionOf', () => {
  it('finds a package only a resolve hook serves, as under Yarn Plug’n’Play', () => {
    const hooked = hookedPackage({ name: 'provino-hooked-package', version: '1.2.3' })
    try {
      expect(packageVersionOf(() => nodeResolve(`${hooked.name}/package.json`))).toBe('1.2.3')
    } finally {
      hooked[Symbol.dispose]()
    }
  })

  it('reads an installed package’s version, and is unknown for a manifest with none', () => {
    expect(packageVersionOf(() => nodeResolve('oxc-resolver/package.json'))).toMatch(
      /^\d+\.\d+\.\d+/,
    )
    const hooked = hookedPackage({ name: 'provino-hooked-package' })
    try {
      expect(packageVersionOf(() => nodeResolve(`${hooked.name}/package.json`))).toBe('unknown')
    } finally {
      hooked[Symbol.dispose]()
    }
  })

  it('rethrows the resolver’s error for a package that is not there', () => {
    expect(() =>
      packageVersionOf(() => nodeResolve('provino-no-such-package/package.json')),
    ).toThrow(expect.objectContaining({ code: expect.stringMatching(/MODULE_NOT_FOUND$/) }))
  })
})
