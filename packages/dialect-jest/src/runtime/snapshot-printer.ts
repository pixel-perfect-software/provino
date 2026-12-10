// The Jest dialect's snapshot printer (T7.10): Jest 30.5.2's `serialize` and its plugin order over
// `pretty-format` 30.5.1, and the words of its failed snapshot matchers. The pieces come from
// `jest-snapshot` (`plugins.ts`, `utils.ts` `serialize`, `index.ts`'s messages); Provino does
// not import `jest-snapshot` at runtime (T7.12's ban), so what it needs is here and in `vendor/`.

import { isPrimitive } from '@jest/get-type'
import type {
  SnapshotMessageInfo,
  SnapshotMessages,
  SnapshotPrinter,
  SnapshotSerializeOptions,
} from '@provino/types'
import { type OptionsReceived, type Plugin, plugins } from 'pretty-format'
// At the realm tier jest-snapshot's own copies run in the file's context, so a value's built-ins
// are the file's: these see them too (`./vendor/file-realm.ts`).
import { format, getType, isInstanceOf } from './vendor/file-realm.ts'
import {
  BG_YELLOW,
  BOLD_WEIGHT,
  jestDiff,
  matcherHint,
  printDiffOrStringify,
  RECEIVED_COLOR,
} from './vendor/jest-expect/lazy-jest-packages.ts'
import { dedentLines } from './vendor/jest-snapshot/dedentLines.ts'
import jestMockSerializer from './vendor/jest-snapshot/mockSerializer.ts'

const {
  DOMCollection,
  DOMElement,
  Immutable,
  ReactElement,
  ReactTestComponent,
  AsymmetricMatcher,
} = plugins

/**
 * Jest's built-in plugins, in its order (`plugins.ts` L9-L22). A serializer added by a project or
 * a test goes in front of them.
 */
const BUILT_IN: readonly Plugin[] = [
  ReactTestComponent,
  ReactElement,
  DOMElement,
  DOMCollection,
  Immutable,
  jestMockSerializer,
  AsymmetricMatcher,
]

/** `escapeRegex`, `indent` and `printFunctionName` as `serialize` (`utils.ts` L56-L72) sets them. */
const SERIALIZE_DEFAULTS = { escapeRegex: true, indent: 2, printFunctionName: false } as const

const NOT_WRITTEN =
  'New snapshot was not written. The update flag must be explicitly passed to write a new snapshot.\n\n' +
  'This is likely because this test is run in a continuous integration (CI) environment in which snapshots are not written by default.'

/** `@jest/snapshot-utils`' `escapeBacktickString`. */
const escapeBacktickString = (text: string): string => text.replaceAll(/`|\\|\${/g, '\\$&')

/** `Snapshot name: \`<test name>: <hint> <count>\``, with the hint in bold weight (index.ts L56-L68). */
function snapshotName(info: SnapshotMessageInfo): string {
  const { currentTestName, hint, count } = info
  const hasNames = currentTestName.length > 0
  const hasHint = hint.length > 0
  return `Snapshot name: \`${hasNames ? escapeBacktickString(currentTestName) : ''}${
    hasNames && hasHint ? ': ' : ''
  }${hasHint ? BOLD_WEIGHT(escapeBacktickString(hint)) : ''} ${count}\``
}

function hintOf(info: SnapshotMessageInfo, updatable: boolean): string {
  const properties = typeof info.properties === 'object'
  const secondArgument = info.hint.length > 0 ? 'hint' : info.isInline ? 'snapshot' : undefined
  return matcherHint(
    info.matcherName,
    undefined,
    properties ? 'properties' : (secondArgument ?? ''),
    {
      ...(properties && secondArgument !== undefined ? { secondArgument } : {}),
      ...(updatable ? { receivedColor: RECEIVED_COLOR.bold } : {}),
    },
  )
}

/** `printSnapshotAndReceived`'s `MAX_DIFF_STRING_LENGTH` (printSnapshot.ts L236). */
const MAX_DIFF_STRING_LENGTH = 20_000

/**
 * `isLineDiffable` (printSnapshot.ts L128-L156) for a value that is not a string: strings are
 * answered before it is asked, so its string branch (`typeof received === 'string'`) is left out.
 */
function isLineDiffable(received: unknown): boolean {
  const receivedType = getType(received)
  if (isPrimitive(received)) return false
  if (receivedType === 'date' || receivedType === 'function' || receivedType === 'regexp') {
    return false
  }
  if (isInstanceOf(received, 'Error')) return false
  return !(
    receivedType === 'object' &&
    typeof (received as { asymmetricMatch?: unknown }).asymmetricMatch === 'function'
  )
}

/** `deserializeString` (utils.ts L83-L84): the quotes off, `\"` and `\\` unescaped. */
const deserializeString = (stringified: string): string =>
  stringified.slice(1, -1).replaceAll(/\\("|\\)/g, '$1')

/** The options of the last `serialize` call, which a failure's text serializes again at indent 0. */
let lastSerializeOptions: SnapshotSerializeOptions = { format: {}, plugins: [] }

/** `serialize(value, indent, snapshotFormat)` (utils.ts L56-L72). */
function serializeAt(
  value: unknown,
  options: SnapshotSerializeOptions,
  indent: number = SERIALIZE_DEFAULTS.indent,
): string {
  return format(value, {
    ...SERIALIZE_DEFAULTS,
    indent,
    plugins: [...options.plugins, ...BUILT_IN] as OptionsReceived['plugins'],
    ...options.format,
  } as OptionsReceived)
}

const noColor = (text: string): string => text

/**
 * `printSnapshotAndReceived` (printSnapshot.ts L238-L355), the text and not the colours of the
 * changed parts: the diff header carries the change counts, a multi-line string that is
 * pretty-format's default form is diffed as unquoted lines, an empty first or last unchanged line
 * shows `↵`, and a line-diffable value is compared dedented when its serializer ignores `indent`.
 */
function snapshotAndReceived(info: SnapshotMessageInfo): string {
  const { received } = info
  let a = info.expected ?? ''
  let b = info.actual
  const twoLines = (): string => `Snapshot: ${a}\nReceived: ${b}`
  if (typeof received === 'string') {
    // The snapshot looks like the default serialization of a string, and so does the received one.
    if (a.length >= 2 && a.startsWith('"') && a.endsWith('"') && b === format(received)) {
      // Neither string multi-line: labelled quoted strings (the labels are the same width).
      if (!a.includes('\n') && !b.includes('\n')) return twoLines()
      a = deserializeString(a)
      b = received
    }
    const options = diffOptions(info)
    const { diffLinesUnified, diffStringsUnified } = jestDiff()
    return a.length <= MAX_DIFF_STRING_LENGTH && b.length <= MAX_DIFF_STRING_LENGTH
      ? diffStringsUnified(a, b, options)
      : diffLinesUnified(a.split('\n'), b.split('\n'), options)
  }
  if (!isLineDiffable(received)) return twoLines()
  const aLines2 = a.split('\n')
  const bLines2 = b.split('\n')
  const options = diffOptions(info)
  const { diffLinesUnified, diffLinesUnified2 } = jestDiff()
  // Fall through to fix a regression for custom serializers that ignore the indent option.
  const b0 = serializeAt(received, lastSerializeOptions, 0)
  if (b0 !== b) {
    const aLines0 = dedentLines(aLines2)
    // null when props include a multiline string, text has more than one adjacent line, or
    // markup does not close: then the plain line diff.
    if (aLines0 !== null) {
      return diffLinesUnified2(aLines2, bLines2, aLines0, b0.split('\n'), options)
    }
  }
  return diffLinesUnified(aLines2, bLines2, options)
}

function diffOptions(info: SnapshotMessageInfo): {
  aAnnotation: string
  bAnnotation: string
  changeLineTrailingSpaceColor: (text: string) => string
  commonLineTrailingSpaceColor: (text: string) => string
  emptyFirstOrLastLinePlaceholder: string
  expand: boolean
  includeChangeCounts: boolean
} {
  return {
    aAnnotation: 'Snapshot',
    bAnnotation: 'Received',
    changeLineTrailingSpaceColor: noColor,
    commonLineTrailingSpaceColor: BG_YELLOW,
    emptyFirstOrLastLinePlaceholder: '↵', // U+21B5
    expand: info.expand,
    includeChangeCounts: true,
  }
}

const messages: SnapshotMessages = {
  mismatch(info): string {
    const difference = snapshotAndReceived(info)
    return `${hintOf(info, true)}\n\n${snapshotName(info)}\n\n${difference}`
  },
  notWritten(info): string {
    const received = `Received:${info.actual.includes('\n') ? '\n' : ' '}${RECEIVED_COLOR.bold(info.actual)}`
    return `${hintOf(info, true)}\n\n${snapshotName(info)}\n\n${NOT_WRITTEN}\n\n${received}`
  },
  propertiesMismatch(info): string {
    const difference = printDiffOrStringify(
      info.properties,
      info.received,
      'Expected properties',
      'Received value',
      info.expand,
    )
    return `${hintOf(info, false)}\n\n${snapshotName(info)}\n\n${difference}`
  },
  // jest-snapshot 30.5.2 `State.ts` L174-L176: a plain `Error`, so it prints without a class name.
  noInlineFrame: (): Error => new Error("Jest: Couldn't infer stack frame for inline snapshot."),
}

const printer: SnapshotPrinter = {
  serialize(value, options): string {
    lastSerializeOptions = options
    return serializeAt(value, options)
  },
  messages,
}

/**
 * The Jest dialect's snapshot printer: what `jestPolicy.snapshot.printer` loads. The worker builds
 * it once.
 * @public
 */
export function jestSnapshotPrinter(): SnapshotPrinter {
  return printer
}
