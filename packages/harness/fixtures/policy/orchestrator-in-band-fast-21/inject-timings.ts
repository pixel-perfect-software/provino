// Jest's global teardown, which runs after Jest has written each file's time to its perf cache
// (`cacheResults`). After the fixture's first run (its `before` run) it gives every file the time
// `timings.json` names, as Jest's own `[status, ms]` entry with status 1 (passed); `null` removes
// the file's entry, so the next run has no history for it. It also removes the `order.txt` that
// run wrote. Later runs find the marker and leave the cache to Jest.
module.exports = async function injectTimings(
  _globalConfig: unknown,
  projectConfig: { readonly cacheDirectory: string },
): Promise<void> {
  const fs = process.getBuiltinModule('node:fs')
  const path = process.getBuiltinModule('node:path')
  const marker = path.join(projectConfig.cacheDirectory, 'timings-injected')
  if (fs.existsSync(marker)) return
  const timings = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'timings.json'), 'utf8'),
  ) as Record<string, number | null>
  const caches = fs
    .readdirSync(projectConfig.cacheDirectory)
    .filter((name) => name.startsWith('perf-cache-'))
  if (caches.length !== 1) throw new Error(`expected one perf cache, found ${caches.length}`)
  const file = path.join(projectConfig.cacheDirectory, caches[0] ?? '')
  const cache = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, [number, number]>
  for (const testPath of Object.keys(cache)) {
    const time = timings[path.basename(testPath)]
    if (time === undefined) throw new Error(`timings.json names no time for ${testPath}`)
    if (time === null) delete cache[testPath]
    else cache[testPath] = [1, time]
  }
  fs.writeFileSync(file, JSON.stringify(cache))
  fs.rmSync('order.txt', { force: true })
  fs.writeFileSync(marker, '')
}
