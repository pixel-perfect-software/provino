interface Options {
  rootDir: string
  defaultResolver: (path: string, options: Options) => string
}

export async function async(path: string, options: Options): Promise<string> {
  return path === 'virtual-dep'
    ? `${options.rootDir}/src/real.ts`
    : options.defaultResolver(path, options)
}
