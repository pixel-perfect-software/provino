import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { describe, it, onTestFinished } from 'provino'
import { main, parseRunArgs } from './cli.ts'
import { parseReporterChoice } from './reporters.ts'
import { USAGE } from './usage.ts'
import { UsageError } from './usage-error.ts'
import { packageVersion } from './version.ts'

function isUsageError(error: unknown, message: RegExp): boolean {
  return (
    error instanceof UsageError && error.code === 'PROVINO_USAGE' && message.test(error.message)
  )
}

function usageError(args: readonly string[], message: RegExp): void {
  assert.throws(
    () => parseRunArgs(args),
    (error) => isUsageError(error, message),
  )
}

describe('parseRunArgs', () => {
  it('takes only --config: every other option is left to the defaults', () => {
    assert.deepEqual(parseRunArgs(['--config', 'p.config.mjs']), {
      type: 'run',
      options: { config: 'p.config.mjs' },
    })
    assert.deepEqual(parseRunArgs(['-c', 'p.config.mjs']), {
      type: 'run',
      options: { config: 'p.config.mjs' },
    })
  })

  it('every positional argument is a test path pattern, and -- ends the flags', () => {
    assert.deepEqual(parseRunArgs(['-c', 'c.mjs', 'math', 'src/a\\.test']), {
      type: 'run',
      options: { config: 'c.mjs', testPathPatterns: ['math', 'src/a\\.test'] },
    })
    // A flag after a pattern is still a flag; after `--` it is a pattern.
    assert.deepEqual(parseRunArgs(['math', '-c', 'c.mjs', '--', '--odd']), {
      type: 'run',
      options: { config: 'c.mjs', testPathPatterns: ['math', '--odd'] },
    })
  })

  it('--no-emoji is RunOptions.emoji false, and provino and html are reporter names (D141, D144)', () => {
    assert.deepEqual(parseRunArgs(['-c', 'c.mjs', '--no-emoji', '--reporter', 'provino']), {
      type: 'run',
      options: { config: 'c.mjs', reporters: ['provino'], emoji: false },
    })
    usageError(['-c', 'c.mjs', '--emoji'], /--emoji/)
    usageError(['-c', 'c.mjs', '--reporter', 'provino', '--reporter', 'provino'], /more than once/)
  })

  it('--outputFile goes to html alone, and beside normalized-json or junit it is theirs (D146)', () => {
    const reportersOf = (args: readonly string[]) => {
      const parsed = parseRunArgs(['-c', 'c.mjs', ...args])
      return parsed.type === 'run' ? parsed.options.reporters : undefined
    }
    assert.deepEqual(reportersOf(['--reporter', 'html', '--outputFile', 'r.html']), [
      ['html', { outputFile: 'r.html' }],
    ])
    // With no file, html is its name and writes its default (provino-report.html in the root).
    assert.deepEqual(reportersOf(['--reporter', 'html']), ['html'])
    assert.deepEqual(
      reportersOf([
        '--reporter',
        'html',
        '--reporter',
        'normalized-json',
        '--outputFile',
        'r.json',
      ]),
      ['html', ['normalized-json', { outputFile: 'r.json' }]],
    )
    assert.deepEqual(
      reportersOf(['--reporter', 'junit', '--reporter', 'html', '--outputFile', 'r.xml']),
      [['junit', { outputFile: 'r.xml' }], 'html'],
    )
    // Two writers that are not html still share one path, whatever html does.
    usageError(
      [
        '-c',
        'c.mjs',
        '--reporter',
        'normalized-json',
        '--reporter',
        'junit',
        '--reporter',
        'html',
        '--outputFile',
        'x',
      ],
      /--outputFile is one path, and normalized-json and junit each write a document/,
    )
    usageError(
      ['-c', 'c.mjs', '--reporter', 'agent', '--outputFile', 'x'],
      /--outputFile needs --reporter normalized-json, junit or html/,
    )
  })

  it('json is no reporter of provino run or run(): the refusal names normalized-json (D235)', () => {
    usageError(['-c', 'c.mjs', '--reporter', 'json'], /"json".*"normalized-json"/)
    usageError(
      ['-c', 'c.mjs', '--reporter', 'json', '--outputFile', 'r.json'],
      /"json".*"normalized-json"/,
    )
    for (const choice of ['json', ['json', { outputFile: 'r.json' }]]) {
      assert.throws(
        () => parseReporterChoice(choice),
        (error) => isUsageError(error, /"json".*"normalized-json"/),
      )
    }
    assert.deepEqual(parseReporterChoice('normalized-json'), {
      kind: 'document',
      name: 'normalized-json',
      options: undefined,
    })
  })

  it('--reporters is --reporter, and the kebab-case flags have camelCase names too', () => {
    const optionsOf = (args: readonly string[]) => {
      const parsed = parseRunArgs(['-c', 'c.mjs', ...args])
      assert.equal(parsed.type, 'run')
      return parsed.type === 'run' ? parsed.options : undefined
    }
    assert.deepEqual(
      optionsOf(['--reporters', 'dot', '--reporters=agent', '--reporter', 'junit'])?.reporters,
      ['dot', 'agent', 'junit'],
    )
    usageError(
      ['-c', 'c.mjs', '--reporters', 'dot', '--reporter', 'dot'],
      /--reporter dot is given more than once/,
    )
    assert.equal(optionsOf(['--updateTimings'])?.updateTimings, true)
    assert.equal(optionsOf(['--mergeReports'])?.mergeReports, 'blob-report')
    assert.equal(optionsOf(['--mergeReports', 'shards'])?.mergeReports, 'shards')
    assert.equal(optionsOf(['--mergeReports=shards', 'math'])?.mergeReports, 'shards')
    assert.deepEqual(optionsOf(['--reporter', 'blob', '--blobDir', 'out'])?.reporters, [
      ['blob', { outputDir: 'out' }],
    ])
    assert.deepEqual(optionsOf(['--reporter', 'blob', '--blobDir=out'])?.reporters, [
      ['blob', { outputDir: 'out' }],
    ])
    // After `--` a camelCase word is a test path pattern, as any other is.
    assert.deepEqual(optionsOf(['--', '--updateTimings'])?.testPathPatterns, ['--updateTimings'])
  })

  it('--tree and --map are RunOptions.views, whatever reporters are named: choosing and refusing are the run’s (reportersFor)', () => {
    const optionsOf = (args: readonly string[]) => {
      const parsed = parseRunArgs(['-c', 'c.mjs', ...args])
      assert.equal(parsed.type, 'run')
      return parsed.type === 'run' ? parsed.options : undefined
    }
    assert.deepEqual(optionsOf(['--tree']), { config: 'c.mjs', views: { tree: true } })
    assert.deepEqual(optionsOf(['--map', '--tree'])?.views, { tree: true, map: true })
    // The reporters are as named, with no `provino` made up for them.
    assert.deepEqual(optionsOf(['--reporter', 'agent', '--reporter', 'provino', '--map']), {
      config: 'c.mjs',
      reporters: ['agent', 'provino'],
      views: { map: true },
    })
    assert.deepEqual(optionsOf(['--reporter', 'agent', '--tree'])?.reporters, ['agent'])
    // With no view there is no `views`.
    assert.equal(optionsOf([])?.views, undefined)
    assert.equal(optionsOf(['--reporter', 'provino'])?.views, undefined)
    // --outputFile still needs a document reporter, whatever the views say.
    usageError(['-c', 'c.mjs', '--tree', '--outputFile', 'o.json'], /--outputFile needs --reporter/)
  })

  it('maps every flag to its option', () => {
    assert.deepEqual(
      parseRunArgs([
        '--config=c.mjs',
        '--maxWorkers',
        '4',
        '--pool',
        'inline',
        '--reporter',
        'default',
        '--reporter',
        'normalized-json',
        '--outputFile',
        'out.json',
        '-t',
        'adds up',
        '--ci',
        '--passWithNoTests',
        '--no-cache',
      ]),
      {
        type: 'run',
        options: {
          config: 'c.mjs',
          maxWorkers: 4,
          pool: 'inline',
          reporters: ['default', ['normalized-json', { outputFile: 'out.json' }]],
          ci: true,
          passWithNoTests: true,
          testNamePattern: 'adds up',
          cache: false,
        },
      },
    )
  })

  it('--coverage is an option of a plain run and of a watch run', () => {
    assert.deepEqual(parseRunArgs(['-c', 'c.mjs', '--coverage']), {
      type: 'run',
      options: { config: 'c.mjs', coverage: true },
    })
    assert.deepEqual(parseRunArgs(['-c', 'c.mjs', '--watch', '--coverage']), {
      type: 'run',
      options: { config: 'c.mjs', coverage: true, watch: 'changed' },
    })
  })

  it('gives normalized-json by name without an outputFile', () => {
    assert.deepEqual(parseRunArgs(['--config', 'c.mjs', '--reporter', 'normalized-json']), {
      type: 'run',
      options: { config: 'c.mjs', reporters: ['normalized-json'] },
    })
  })

  it('names each built-in reporter, and gives --outputFile to the one document reporter', () => {
    for (const name of [
      'default',
      'verbose',
      'dot',
      'agent',
      'github-actions',
      'normalized-json',
      'junit',
    ]) {
      assert.deepEqual(parseRunArgs(['--config', 'c.mjs', '--reporter', name]), {
        type: 'run',
        options: { config: 'c.mjs', reporters: [name] },
      })
    }
    assert.deepEqual(
      parseRunArgs([
        '--config',
        'c.mjs',
        '--reporter',
        'dot',
        '--reporter',
        'junit',
        '--outputFile',
        'r/junit.xml',
      ]),
      {
        type: 'run',
        options: { config: 'c.mjs', reporters: ['dot', ['junit', { outputFile: 'r/junit.xml' }]] },
      },
    )
    assert.deepEqual(
      parseRunArgs([
        '--config',
        'c.mjs',
        '--reporter',
        'normalized-json',
        '--outputFile',
        'r.json',
      ]),
      {
        type: 'run',
        options: { config: 'c.mjs', reporters: [['normalized-json', { outputFile: 'r.json' }]] },
      },
    )
  })

  it('reads -t=<pattern> and -c=<file> as the long options, without the =', () => {
    assert.deepEqual(parseRunArgs(['-c=c.mjs', '-t=adds up']), {
      type: 'run',
      options: { config: 'c.mjs', testNamePattern: 'adds up' },
    })
    // A value that itself holds an =, and the other spellings that already worked.
    assert.deepEqual(parseRunArgs(['-c', 'c.mjs', '-t=a=b']), {
      type: 'run',
      options: { config: 'c.mjs', testNamePattern: 'a=b' },
    })
    assert.deepEqual(parseRunArgs(['-c', 'c.mjs', '-ta']), {
      type: 'run',
      options: { config: 'c.mjs', testNamePattern: 'a' },
    })
    assert.deepEqual(parseRunArgs(['-c', 'c.mjs', '-t', 'a']), {
      type: 'run',
      options: { config: 'c.mjs', testNamePattern: 'a' },
    })
  })

  it('reads --bail with or without a count: --bail, --bail=3 and --bail 3 (T9.10)', () => {
    const bail = (...args: string[]) =>
      (parseRunArgs(['--config', 'c.mjs', ...args]) as { options: { bail?: number } }).options.bail
    assert.equal(bail('--bail'), 1)
    assert.equal(bail('--bail=3'), 3)
    assert.equal(bail('--bail', '3'), 3)
    assert.equal(bail('--bail=0'), 0, 'zero is off, as in Jest')
    assert.equal(bail(), undefined)
    // After `--` everything is a pattern, whatever it looks like.
    const after = parseRunArgs(['--config', 'c.mjs', '--bail', '--', '--bail', '3', '-t=x'])
    assert.deepEqual(after, {
      type: 'run',
      options: { config: 'c.mjs', bail: 1, testPathPatterns: ['--bail', '3', '-t=x'] },
    })
    // A flag after a bare --bail is a flag, not its count.
    assert.deepEqual(parseRunArgs(['--config', 'c.mjs', '--bail', '--ci']), {
      type: 'run',
      options: { config: 'c.mjs', bail: 1, ci: true },
    })
    usageError(['--config', 'c.mjs', '--bail=x'], /--bail must be a whole number/)
    usageError(['--config', 'c.mjs', '--bail=-1'], /--bail must be a whole number/)
    usageError(['--config', 'c.mjs', '--bail=1.5'], /--bail must be a whole number/)
  })

  it('reads --forceExit and --detectOpenHandles (T9.10)', () => {
    assert.deepEqual(parseRunArgs(['--config', 'c.mjs', '--forceExit', '--detectOpenHandles']), {
      type: 'run',
      options: { config: 'c.mjs', detectOpenHandles: true },
      forceExit: true,
    })
  })

  it('reads the recycling and deadline flags (T9.5)', () => {
    assert.deepEqual(
      parseRunArgs([
        '--config',
        'c.mjs',
        '--workerMemoryLimit',
        '512MB',
        '--maxFilesPerWorker',
        '3',
        '--fileTimeout',
        '5000',
      ]),
      {
        type: 'run',
        options: {
          config: 'c.mjs',
          workerMemoryLimit: 512_000_000,
          maxFilesPerWorker: 3,
          fileTimeoutMs: 5000,
        },
      },
    )
    const limit = (text: string) =>
      (
        parseRunArgs(['--config', 'c.mjs', '--workerMemoryLimit', text]) as {
          options: { workerMemoryLimit?: number }
        }
      ).options.workerMemoryLimit
    assert.equal(limit('0'), 0, 'every file')
    assert.equal(limit('1024'), 1024)
    assert.equal(limit('1.5gb'), 1_500_000_000)
    assert.equal(limit('2 KB'), 2000)
    assert.equal(limit('512MiB'), 512 * 1024 * 1024)
    usageError(['--config', 'c.mjs', '--workerMemoryLimit', 'lots'], /--workerMemoryLimit must be/)
    usageError(['--config', 'c.mjs', '--workerMemoryLimit=-5'], /--workerMemoryLimit must be/)
    usageError(['--config', 'c.mjs', '--maxFilesPerWorker', '0'], /--maxFilesPerWorker must be/)
    usageError(['--config', 'c.mjs', '--fileTimeout', '0'], /--fileTimeout must be/)
    usageError(['--config', 'c.mjs', '--fileTimeout', '1s'], /--fileTimeout must be/)
  })

  it('refuses a repeated --reporter', () => {
    usageError(
      ['--config', 'c.mjs', '--reporter', 'normalized-json', '--reporter', 'normalized-json'],
      /--reporter normalized-json is given more than once/,
    )
    usageError(
      ['--config', 'c.mjs', '--reporter', 'default', '--reporter', 'default'],
      /--reporter default is given more than once/,
    )
    assert.equal(
      parseRunArgs(['--config', 'c.mjs', '--reporter', 'default', '--reporter', 'normalized-json'])
        .type,
      'run',
    )
  })

  it('is help for --help, even without --config', () => {
    assert.deepEqual(parseRunArgs(['--help']), { type: 'help' })
    assert.deepEqual(parseRunArgs(['-h']), { type: 'help' })
  })

  it('refuses what it does not understand', () => {
    // No --config is the walk up from the working directory's (D196), found when the command runs.
    assert.deepEqual(parseRunArgs([]), { type: 'run', options: {} })
    usageError(['--config'], /--config/)
    usageError(['--config', 'c.mjs', '--nope'], /--nope/)
    usageError(['--config', 'c.mjs', '--pool', 'cluster'], /--pool/)
    usageError(['--config', 'c.mjs', '--reporter', 'tap'], /unknown reporter "tap"/)
    // A misspelt name is named as such, not reported as a missing document reporter.
    usageError(
      ['--config', 'c.mjs', '--reporter', 'junitt', '--outputFile', 'o.xml'],
      /unknown reporter "junitt"/,
    )
    usageError(
      ['--config', 'c.mjs', '--outputFile', 'o.json'],
      /needs --reporter normalized-json, junit or html/,
    )
    usageError(
      ['--config', 'c.mjs', '--reporter', 'default', '--outputFile', 'o.json'],
      /needs --reporter normalized-json, junit or html/,
    )
    usageError(
      [
        '--config',
        'c.mjs',
        '--reporter',
        'normalized-json',
        '--reporter',
        'junit',
        '--outputFile',
        'o.json',
      ],
      /--outputFile is one path, and normalized-json and junit each write a document/,
    )
    for (const bad of ['0', '-1', '1.5', 'abc', '', '1e3', '99999999999999999999']) {
      usageError(['--config', 'c.mjs', '--maxWorkers', bad], /--maxWorkers/)
    }
  })
})

/** A writable that keeps what it is given. */
class Sink extends Writable {
  text = ''
  override _write(chunk: Buffer, _encoding: BufferEncoding, done: () => void): void {
    this.text += chunk.toString()
    done()
  }
}

describe('main', () => {
  it('prints the usage text for --help, to stdout, and passes', async () => {
    const stdout = new Sink()
    const stderr = new Sink()
    assert.equal(await main(['--help'], { stdout, stderr }), 0)
    assert.equal(stdout.text, USAGE)
    assert.equal(stderr.text, '')
  })

  it('prints the package version for --version, to stdout, and passes', async () => {
    const stdout = new Sink()
    const stderr = new Sink()
    assert.equal(await main(['--version'], { stdout, stderr }), 0)
    assert.equal(stdout.text, `${packageVersion()}\n`)
    assert.match(stdout.text, /^\d+\.\d+\.\d+\S*\n$/)
    assert.equal(stderr.text, '')
    assert.match(USAGE, /--version/)
  })

  it('is exit code 2 with the message and the usage text on stderr for bad usage', async () => {
    // `jest` and `vitest` are commands now (`provino vitest` ends 1 on its errors, as Vitest does),
    // and a bare `provino` in a directory with nothing to run is bad usage. That directory is an
    // empty one: this package has a provino.config.ts of its own since its tests run on Provino
    // (B27h3), so from the working directory `provino run` would find it and run this suite.
    const cwd = mkdtempSync(join(tmpdir(), 'provino-cli-usage-'))
    onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
    for (const argv of [
      ['walk'],
      ['run'],
      ['run', '--config', 'c.mjs', '--bad'],
      ['init', '--force'],
      ['init', 'here'],
    ]) {
      const stdout = new Sink()
      const stderr = new Sink()
      assert.equal(await main(argv, { stdout, stderr, cwd }), 2, argv.join(' '))
      assert.equal(stdout.text, '')
      assert.ok(stderr.text.startsWith('Provino: '), stderr.text)
      assert.ok(stderr.text.endsWith(USAGE), 'the usage text follows the message')
    }
  })

  it('lists init in the usage text and answers init --help with it', async () => {
    assert.match(USAGE, /^ {2}init /m)
    const stdout = new Sink()
    assert.equal(await main(['init', '-h'], { stdout, stderr: new Sink() }), 0)
    assert.equal(stdout.text, USAGE)
  })

  it('still takes init as a test path pattern after run', () => {
    assert.deepEqual(parseRunArgs(['--config', 'c.mjs', 'init']), {
      type: 'run',
      options: { config: 'c.mjs', testPathPatterns: ['init'] },
    })
  })

  it('says in the usage text that --pool inline keeps a leaked handle alive', () => {
    assert.match(USAGE, /inline\s+runs in this process, so a leaked handle keeps it alive/)
  })

  it('is exit code 2 for a config file that is not there, without the usage text', async () => {
    const stderr = new Sink()
    assert.equal(
      await main(['run', '--config', '/nonexistent/provino.config.mjs'], {
        stdout: new Sink(),
        stderr,
      }),
      2,
    )
    assert.match(stderr.text, /can't load the config file/)
    assert.doesNotMatch(stderr.text, /Usage:/)
  })
})
