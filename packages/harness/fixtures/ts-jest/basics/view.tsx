declare global {
  namespace JSX {
    interface IntrinsicElements {
      div: { id?: string }
    }
  }
}

export function h(tag: string, props: Record<string, unknown> | null, ...children: unknown[]) {
  return { tag, props, children }
}

export const element = <div id="a">text</div>
