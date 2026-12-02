import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, test } from 'provino'
import { type ApiEntry, extractorConfigObject, publicApiChanged } from './api-reports.ts'
import { readManifest } from './package-json.ts'
import { ROOT } from './workspace.ts'

const dir = join(ROOT, 'packages/core')
const entry: ApiEntry = {
  pkg: { dir, rel: 'packages/core', manifest: readManifest(dir) },
  name: 'index',
  dts: join(dir, 'dist/index.d.ts'),
  report: 'etc/core.api.md',
}

describe('the API Extractor configuration', () => {
  test('puts the types a declaration uses but does not export into the report', () => {
    const config = extractorConfigObject(entry, '/work')
    assert.equal(config.apiReport?.includeForgottenExports, true)
  })

  test('keeps the forgotten-export message visible, outside the report file', () => {
    const rule = extractorConfigObject(entry, '/work').messages?.extractorMessageReporting?.[
      'ae-forgotten-export'
    ]
    assert.equal(rule?.logLevel, 'warning')
    assert.equal(rule?.addToApiReportFile, false)
  })
})

const report = (...blocks: string[]): string => `\`\`\`ts\n${blocks.join('\n\n')}\n\`\`\`\n`
const exported = '// @public\nexport function f(): Row;'
const hidden = (shape: string): string =>
  `// @public\ninterface Row {\n    readonly a: ${shape};\n}`

describe('publicApiChanged with forgotten exports in the report', () => {
  test('a forgotten type first appearing is the report becoming complete, not a change', () => {
    assert.equal(publicApiChanged(report(exported), report(exported, hidden('number'))), false)
  })

  test('a change to the shape of a forgotten type is a change', () => {
    assert.equal(
      publicApiChanged(report(exported, hidden('number')), report(exported, hidden('string'))),
      true,
    )
  })

  test('an exported declaration added is still a change', () => {
    assert.equal(
      publicApiChanged(report(exported), report(exported, '// @public\nexport const g: 1;')),
      true,
    )
  })
})
