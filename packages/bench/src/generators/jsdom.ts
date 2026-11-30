import { pickDistinct, randomBelow, seededRandom } from '../internal/prng.ts'
import {
  apiImport,
  commonFiles,
  FLAVOUR_DIR,
  type Flavour,
  type GeneratedFile,
  lines,
  pad,
  prologue,
  renderExports,
  renderImport,
  testFiles,
} from './render.ts'

/**
 * Tests in every `jsdom-N` file.
 * @public
 */
export const JSDOM_TESTS_PER_FILE = 6

/**
 * Widget modules the test files share; each file imports two of them.
 * @public
 */
export const JSDOM_WIDGETS = 12

const JSDOM_SEED = 900_001

const NOUNS = [
  'Garden',
  'Harbour',
  'Orchard',
  'Lantern',
  'Meadow',
  'Quarry',
  'Compass',
  'Glacier',
  'Beacon',
  'Thicket',
  'Canyon',
  'Ferry',
] as const

const ITEM_WORDS = ['alder', 'birch', 'cedar', 'dune', 'elm', 'fern', 'gorse', 'heath'] as const

interface WidgetSpec {
  readonly title: string
  readonly label: string
  readonly items: readonly string[]
}

function widgetSpec(widget: number): WidgetSpec {
  const random = seededRandom(JSDOM_SEED + widget)
  const label = NOUNS[widget % NOUNS.length] as string
  const count = 2 + randomBelow(random, 4)
  const items = pickDistinct(random, ITEM_WORDS.length, count).map(
    (pick) => `${ITEM_WORDS[pick] as string} ${pad(widget, 2)}`,
  )
  return { title: `Widget ${pad(widget, 2)}: ${label}`, label, items }
}

// A generated string literal. The texts are words, digits, spaces and colons, so none holds a quote
// or a backslash, and one way of quoting them is enough.
function quote(text: string): string {
  return `'${text}'`
}

function widgetName(widget: number): string {
  return `w${pad(widget, 2)}`
}

// A plain-DOM widget: a heading, a list, a button that counts its clicks, a text input that
// mirrors its value, and a form whose submit is prevented and counted. No framework and no JSX,
// so the bed measures the environment and the DOM path, not a compiler.
function renderWidget(widget: number, flavour: Flavour): string {
  const { title, label, items } = widgetSpec(widget)
  return lines([
    ...prologue(flavour),
    `const TITLE = ${quote(title)}`,
    `const LABEL = ${quote(label)}`,
    `const ITEMS = [${items.map(quote).join(', ')}]`,
    '',
    'function output(name, text) {',
    "  const element = document.createElement('output')",
    "  element.setAttribute('aria-label', LABEL + ' ' + name)",
    '  element.textContent = text',
    '  return element',
    '}',
    '',
    'function render(container, props) {',
    "  const root = document.createElement('section')",
    "  const heading = document.createElement('h2')",
    '  heading.textContent = TITLE',
    "  const list = document.createElement('ul')",
    '  for (const item of ITEMS) {',
    "    const entry = document.createElement('li')",
    '    entry.textContent = item',
    '    list.appendChild(entry)',
    '  }',
    "  const button = document.createElement('button')",
    "  button.type = 'button'",
    "  button.textContent = 'Add ' + LABEL",
    "  const total = output('total', '0')",
    '  let clicks = 0',
    "  button.addEventListener('click', () => {",
    '    clicks += props.step',
    '    total.textContent = String(clicks)',
    '  })',
    "  const input = document.createElement('input')",
    "  input.type = 'text'",
    "  input.setAttribute('aria-label', LABEL + ' name')",
    "  const mirror = output('greeting', props.greeting)",
    "  input.addEventListener('input', () => {",
    "    mirror.textContent = props.greeting + ', ' + input.value",
    '  })',
    "  const form = document.createElement('form')",
    "  form.setAttribute('aria-label', LABEL + ' form')",
    "  const submitted = output('submits', '0')",
    '  let submits = 0',
    "  form.addEventListener('submit', (event) => {",
    '    event.preventDefault()',
    '    submits += 1',
    '    submitted.textContent = String(submits)',
    '  })',
    '  form.append(submitted)',
    '  root.append(heading, list, button, total, input, mirror, form)',
    '  container.appendChild(root)',
    '  return root',
    '}',
    '',
    renderExports(flavour, ['render']),
  ])
}

function renderJsdomTest(index: number, flavour: Flavour): string {
  const random = seededRandom(JSDOM_SEED + 1000 + index)
  const [first, second] = pickDistinct(random, JSDOM_WIDGETS, 2) as [number, number]
  const a = widgetSpec(first)
  const b = widgetSpec(second)
  const clicks = 1 + randomBelow(random, 6)
  const step = 1 + randomBelow(random, 4)
  const typed = `v${pad(index, 4)}`
  const greeting = `Hello ${pad(index, 4)}`
  const props = `{ step: ${step}, greeting: '${greeting}' }`
  return lines([
    ...prologue(flavour),
    ...apiImport(flavour, ['afterEach', 'describe', 'expect', 'test']),
    renderImport(flavour, {
      kind: 'named',
      names: ['fireEvent', 'screen', 'within'],
      from: '@testing-library/dom',
    }),
    renderImport(flavour, {
      kind: 'namespace',
      name: widgetName(first),
      from: `../src/widgets/${widgetName(first)}.js`,
    }),
    renderImport(flavour, {
      kind: 'namespace',
      name: widgetName(second),
      from: `../src/widgets/${widgetName(second)}.js`,
    }),
    '',
    'function mount(widget, props) {',
    "  const container = document.createElement('div')",
    '  document.body.appendChild(container)',
    '  widget.render(container, props)',
    '  return container',
    '}',
    '',
    `describe('jsdom ${pad(index, 4)}', () => {`,
    '  afterEach(() => document.body.replaceChildren())',
    '',
    "  test('the heading is found by its role and name', () => {",
    `    mount(${widgetName(first)}, ${props})`,
    `    expect(screen.getByRole('heading', { name: '${a.title}' }).textContent).toBe('${a.title}')`,
    '  })',
    '',
    "  test('the list holds every item', () => {",
    `    const container = mount(${widgetName(second)}, ${props})`,
    "    const entries = within(container).getAllByRole('listitem')",
    `    expect(entries.length).toBe(${b.items.length})`,
    `    expect(entries.map((entry) => entry.textContent)).toEqual([${b.items.map(quote).join(', ')}])`,
    '  })',
    '',
    `  test('${clicks} clicks show ${clicks * step}', () => {`,
    `    const container = mount(${widgetName(first)}, ${props})`,
    `    const button = within(container).getByRole('button', { name: 'Add ${a.label}' })`,
    `    for (let click = 0; click < ${clicks}; click++) fireEvent.click(button)`,
    `    expect(within(container).getByLabelText('${a.label} total').textContent).toBe('${clicks * step}')`,
    '  })',
    '',
    "  test('an input event updates the label', () => {",
    `    const container = mount(${widgetName(second)}, ${props})`,
    `    fireEvent.input(within(container).getByLabelText('${b.label} name'), { target: { value: '${typed}' } })`,
    `    expect(within(container).getByLabelText('${b.label} greeting').textContent).toBe('${greeting}, ${typed}')`,
    '  })',
    '',
    "  test('a submit is prevented and counted', () => {",
    `    const container = mount(${widgetName(first)}, ${props})`,
    `    const form = within(container).getByLabelText('${a.label} form')`,
    '    expect(fireEvent.submit(form)).toBe(false)',
    `    expect(within(container).getByLabelText('${a.label} submits').textContent).toBe('1')`,
    '  })',
    '',
    "  test('the body holds only this test’s container', () => {",
    `    const container = mount(${widgetName(second)}, ${props})`,
    '    expect(document.body.children.length).toBe(1)',
    '    expect(document.body.firstElementChild).toBe(container)',
    '  })',
    '})',
  ])
}

/**
 * The files of a `jsdom-N` suite for a flavour: twelve plain-DOM widget modules and N test files
 * that each render two of them with Testing Library's queries and events, in a jsdom environment.
 * @public
 */
export function jsdomFiles(
  suite: string,
  count: number,
  flavour: Flavour,
): readonly GeneratedFile[] {
  const dir = FLAVOUR_DIR[flavour]
  return [
    ...commonFiles(suite, flavour, 'jsdom'),
    ...Array.from({ length: JSDOM_WIDGETS }, (_, widget) => ({
      path: `${dir}/src/widgets/${widgetName(widget)}.js`,
      contents: renderWidget(widget, flavour),
    })),
    ...testFiles(dir, 'jsdom', count, (index) => renderJsdomTest(index, flavour)),
  ]
}
