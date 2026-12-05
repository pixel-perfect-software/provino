// Paths the extractor leaves out of a corpus tree, always, wherever it runs. Claude Code's agent
// sandbox refuses to create `.vscode/` and `.idea/` files, `.mcp.json`, git configuration files,
// `.ripgreprc` and shell start-up files, so an extraction that included them would give a different
// tree in an agent's shell and in a terminal. None is read by a test suite as a test input (editor
// settings, empty submodule pointers). `.env*` files are kept: a repository commits them as test
// fixtures, and extraction runs in a terminal (an agent-run `corpus fetch` fails to write them).
// `FetchResult.leftOut` lists what was left out so a reviewer can check.

/** Directories left out whole. */
const LEFT_OUT_DIRS: readonly string[] = ['.vscode', '.idea']

/** Files left out by name, wherever they are. */
const LEFT_OUT_FILES: readonly string[] = [
  '.mcp.json',
  '.gitmodules',
  '.gitconfig',
  '.ripgreprc',
  '.bashrc',
  '.zshrc',
  '.profile',
]

/** `tar --exclude` patterns, matched against the whole member name (`*` crosses `/`). */
export const LEFT_OUT_PATTERNS: readonly string[] = [
  ...LEFT_OUT_DIRS.flatMap((dir) => [`*/${dir}`, `*/${dir}/*`]),
  ...LEFT_OUT_FILES.map((file) => `*/${file}`),
]

/**
 * Whether a repository-relative tarball entry is one `LEFT_OUT_PATTERNS` excludes.
 * @public
 */
export function isLeftOut(entry: string): boolean {
  const segments = entry.split('/')
  const name = segments.at(-1) ?? ''
  return LEFT_OUT_FILES.includes(name) || LEFT_OUT_DIRS.some((dir) => segments.includes(dir))
}
