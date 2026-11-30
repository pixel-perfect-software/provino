// CI's entry for the scope action: does the lockfile move what a check loads?
//   node tooling/packaging/src/lockfile-scope-cli.ts --importer <workspace dir>… [--base <ref>]
// Prints `true` (run the check) or `false` (skip) on stdout and the reason on stderr. Any failure
// prints `true`: it fails closed.
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { decideFromGit } from './lockfile-scope.ts'

try {
  const { values } = parseArgs({
    options: {
      importer: { type: 'string', multiple: true },
      base: { type: 'string', default: 'origin/main' },
    },
  })
  const importers = values.importer ?? []
  if (importers.length === 0) throw new Error('lockfile-scope needs --importer <workspace dir>')
  const root = fileURLToPath(new URL('../../..', import.meta.url))
  const decision = decideFromGit(root, values.base, importers)
  console.error(`${importers.join(', ')}: ${decision.reason}.`)
  console.log(String(decision.run))
} catch (error) {
  console.error(`lockfile-scope failed: ${error instanceof Error ? error.message : String(error)}`)
  console.log('true')
}
