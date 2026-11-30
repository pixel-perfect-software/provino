#!/usr/bin/env node
// The Node subjects of `bench:loader native-path`: one fresh process that `import()`s each corpus
// test file through Node's own ES-module loader, TypeScript stripped by a `module.registerHooks`
// load hook, with Node's compile cache on. Usage: native-path-node.ts <node-strip|node-cached> <root> <files> <cache dir>
//   node-strip   strips on every load.
//   node-cached  reads the stripped text from `<cache dir>/stripped`, written by the unmeasured
//                pass, as a warm transform cache hit gives Provino its text. The sha1 and the two
//                reads (the source, then the cached text) inside its timed `import()` mirror the
//                transform cache's own content hash (`packages/transform/src/cache/fingerprint.ts`)
//                and entry read: they are in the gap on purpose, as they are Provino's.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { enableCompileCache, registerHooks, stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { testPaths } from './native-path-corpus.ts'

const [subject = '', root = '', filesText = '0', cacheDir = ''] = process.argv.slice(2)
const strippedDir = join(cacheDir, 'stripped')
mkdirSync(strippedDir, { recursive: true })
const status = enableCompileCache(join(cacheDir, 'compile'))
if (status.directory === undefined) throw new Error(`compile cache not enabled: ${status.message}`)

function stripped(path: string): string {
  const source = readFileSync(path, 'utf8')
  if (subject !== 'node-cached') return stripTypeScriptTypes(source)
  const entry = join(strippedDir, createHash('sha1').update(path).update(source).digest('hex'))
  try {
    return readFileSync(entry, 'utf8')
  } catch {
    const text = stripTypeScriptTypes(source)
    writeFileSync(entry, text)
    return text
  }
}

registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith('file:') || !url.endsWith('.ts') || url.includes('/node_modules/')) {
      return nextLoad(url, context)
    }
    return { format: 'module', source: stripped(fileURLToPath(url)), shortCircuit: true }
  },
})

const files = testPaths(Number(filesText)).map((path) => pathToFileURL(join(root, path)).href)
const loadMs: number[] = []
let checksum = 0
const start = performance.now()
for (const file of files) {
  const began = performance.now()
  const loaded = (await import(file)) as { readonly value: number }
  loadMs.push(performance.now() - began)
  checksum += loaded.value
}
const totalMs = performance.now() - start
process.stdout.write(
  `${JSON.stringify({ subject, files: files.length, loadMs, totalMs, checksum })}\n`,
)
