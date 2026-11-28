export default function setup(project: { provide: (key: string, value: unknown) => void }) {
  project.provide('fromSetup', 'setup')
  project.provide('overridden', 'setup')
}
