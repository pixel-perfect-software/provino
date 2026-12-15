const recorded: string[] = []

function describe(value: unknown): string {
  if (typeof value === 'function') return value.name
  if (Array.isArray(value)) return `[${value.map(describe).join(', ')}]`
  return String(value)
}

;(Reflect as unknown as { metadata: unknown }).metadata = (key: string, value: unknown) => {
  return (_target: object, property?: string | symbol): void => {
    recorded.push(`${String(property ?? 'class')} ${key} ${describe(value)}`)
  }
}

export function metadataLines(): readonly string[] {
  return recorded
}
