// Checks `define` values the way the pipeline reads them: one probe through Oxc's own define
// handling, so a value is accepted exactly when the pipeline accepts it.
import { transformSync } from 'oxc-transform'

/**
 * The keys of `define` whose replacement Oxc refuses (a value that is not one expression, such as
 * `'1 +'` or `'a; b'`), each with Oxc's reason. A refused value fails every transformed file, so
 * the coordinator asks once before any worker starts. Empty when every value is accepted.
 * @public
 */
export function refusedDefines(define: Readonly<Record<string, string>>): Record<string, string> {
  const refused: Record<string, string> = Object.create(null)
  for (const [key, replacement] of Object.entries(define)) {
    const { errors } = transformSync('define-probe.ts', `void (${key})\n`, {
      define: { [key]: replacement },
    })
    const [first] = errors
    if (first === undefined) continue
    // Oxc names the value and the key before its reason, as the caller's message does.
    const lead = `The define value \`${replacement}\` for key \`${key}\` is not a valid expression: `
    refused[key] = first.message.startsWith(lead) ? first.message.slice(lead.length) : first.message
  }
  return refused
}
