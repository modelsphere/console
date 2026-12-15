import { readHostSDK } from "./host-global";
// @modelsphere/plugin-sdk — React shim for UMD plugins.
// The build preset aliases every `import React` in plugin bundles here so all
// plugins share the single React instance provided by the host.
//
// Export the full commonly used public React surface rather than only symbols
// referenced directly by app code: missing an export fails at build time with
// "No matching export" inside transitive libraries (for example, recharts needs
// Component / PureComponent and lucide-react needs forwardRef). This superset
// replaces the per-plugin shims consolidated into definePluginConfig.
const R = readHostSDK()?.React as any
if (!R) throw new Error('[modelsphere-plugin-sdk] React not found in __RISE_SDK__ — is this running inside Rise Console?')

export default R
export const {
  // hooks
  useState,
  useEffect,
  useCallback,
  useRef,
  useMemo,
  useContext,
  useReducer,
  useLayoutEffect,
  useImperativeHandle,
  useDebugValue,
  useId,
  useTransition,
  useDeferredValue,
  useSyncExternalStore,
  useInsertionEffect,
  // elements and components
  createElement,
  cloneElement,
  createContext,
  createRef,
  forwardRef,
  memo,
  lazy,
  Suspense,
  Fragment,
  StrictMode,
  Children,
  Component,
  PureComponent,
  isValidElement,
  startTransition,
  version,
} = R
