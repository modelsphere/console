import { readHostSDK } from './host-global'

const ReactDOM = readHostSDK()?.ReactDOM as Record<string, any> | undefined
if (!ReactDOM) throw new Error('[modelsphere-plugin-sdk] ReactDOM is not provided by the host')

export default ReactDOM
export const {
  browser,
  createPortal,
  flushSync,
  preconnect,
  prefetchDNS,
  preinit,
  preinitModule,
  preload,
  preloadModule,
  requestFormReset,
  useFormState,
  useFormStatus,
  unstable_batchedUpdates,
  version,
} = ReactDOM
