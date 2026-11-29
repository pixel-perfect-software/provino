// B25g: `@provino/dialect-vitest/vite-bridge`'s `loadViteBridge` is what `@provino/transform/vite`'s
// module host calls it as (`ViteBridgeLoader`): the host loads the bridge by ref, so only a type can
// hold the two together, and the bench is the one package that may import both.
import { loadViteBridge } from '@provino/dialect-vitest/vite-bridge'
import type { ViteBridgeLoader } from '@provino/transform/vite'
import { expectTypeOf } from 'expect-type'

expectTypeOf(loadViteBridge).toExtend<ViteBridgeLoader>()
// @ts-expect-error a loader that gives no live plugins is not the bridge the host calls
export const noPlugins: ViteBridgeLoader = async () => ({ config: null })
