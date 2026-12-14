// JSON with comments and trailing commas (what `.swcrc` and most `.babelrc` files are), read without a
// JSON5 dependency. A file that uses more than that (unquoted keys, single quotes) is `undefined`,
// so the caller declines rather than guessing.

/** `text` with its comments and trailing commas removed, or `null` when a string never ends. */
function strip(text: string): string | null {
  let out = ''
  let index = 0
  while (index < text.length) {
    const char = text[index] ?? ''
    const next = text[index + 1]
    if (char === '"') {
      let end = index + 1
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1
      if (end >= text.length) return null
      out += text.slice(index, end + 1)
      index = end + 1
    } else if (char === '/' && next === '/') {
      const end = text.indexOf('\n', index)
      index = end === -1 ? text.length : end
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2)
      if (end === -1) return null
      index = end + 2
    } else {
      out += char
      index++
    }
  }
  return out.replace(/,(\s*[}\]])/g, '$1')
}

/** The parsed value, or `undefined` when `text` isn't JSON once comments and trailing commas go. */
export function parseLenientJson(text: string): unknown {
  const plain = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const stripped = strip(plain)
  if (stripped === null) return undefined
  try {
    return JSON.parse(stripped)
  } catch {
    return undefined
  }
}
