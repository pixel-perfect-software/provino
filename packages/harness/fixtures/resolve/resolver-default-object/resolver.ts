interface Options {
  rootDir: string
  defaultResolver: (path: string, options: Options) => string
}

export default {
  sync(path: string, options: Options): string {
    return path === 'virtual-dep'
      ? `${options.rootDir}/src/real.ts`
      : options.defaultResolver(path, options)
  },
}
