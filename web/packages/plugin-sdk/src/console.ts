import type { ComponentType, ReactNode } from 'react'
import { getBusiness, getHostSDK } from './host'
import type { PresentationExtensionRegistration } from './types'

export type Locale = 'zh-CN' | 'en-US'
export type TFn = (key: string, options?: Record<string, unknown>) => string
export interface Me {
  name: string
  groups: string[]
  email?: string
  isAdmin: boolean
  permissions: string[]
  requirePasswordReset: boolean
  authDisabled?: boolean
}
export interface ConsoleAuthState {
  me: Me | null
  loading: boolean
  login: (username: string, password: string) => Promise<void>
  logout: () => void
}
export interface ConsolePermissionsState {
  has: (permission: string) => boolean
  username?: string
}
export interface BackendCapability {
  configured: boolean
  canRead: boolean
  canWrite: boolean
}
export type Capabilities = Record<string, BackendCapability>
export interface ConsoleCapabilityState {
  data?: Capabilities
  loading: boolean
  failed: boolean
  stale: boolean
  error?: unknown
  retry: () => void
}
export interface ExtensionResource {
  resourceKey: string
  resource: unknown
}
export interface LoadedResourceData {
  extensions: readonly { plugin: string; id: string }[]
  values: readonly unknown[]
}
export interface ResourceExtensionContextInput<T = unknown> {
  resourceType: string
  resourceKey: string
  resource: T
}
export type ResourcePresentationTab = NonNullable<PresentationExtensionRegistration['tab']>
export interface ResourcePresentation {
  key: string
  content: ReactNode
  tab?: ResourcePresentationTab
}
export interface ResourceExtensionSurfaceProps<T = unknown> extends ResourceExtensionContextInput<T> {
  placement: string
  fallback?: ReactNode
}
export interface ConsoleRuntime {
  apiFetch: (input: string, init?: RequestInit) => Promise<Response>
  request: <T>(method: string, path: string, body?: unknown) => Promise<T>
  ApiError: new (status: number, message: string) => Error & { status: number }
  useAuth: () => ConsoleAuthState
  usePermissions: () => ConsolePermissionsState
  useCapabilities: () => ConsoleCapabilityState
  useModulePath: () => (path: string) => string
  PermissionGuard: ComponentType<{ permission: string; children: ReactNode; fallback?: ReactNode }>
  CopyButton: ComponentType<{ text: string | (() => string); label?: string; className?: string }>
  formatDateTime: (value: string | number | Date) => string
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string
  registerI18n: (namespace: string, resources: Partial<Record<Locale, object>>) => void
  getT: (namespace: string) => TFn
  useT: (namespace: string) => TFn
  useLocale: () => { locale: Locale; setLocale: (locale: Locale) => void }
  tNodes: (t: TFn, key: string, nodes: Record<string, ReactNode>, values?: Record<string, unknown>) => ReactNode
  useResourceExtensionData: (resourceType: string, resources: readonly ExtensionResource[]) => Map<string, LoadedResourceData>
  useResourceActions: (resourceType: string, resources: readonly ExtensionResource[]) => (resourceKey: string, resource: unknown, action: string) => false | string
  evaluateResourceAction: <T>(resourceType: string, resourceKey: string, resource: T, action: string, loaded?: LoadedResourceData) => false | string
  useResourcePresentations: <T>(context: ResourceExtensionContextInput<T> | null, placement: string, requireBackendRead?: boolean) => ResourcePresentation[]
  ResourceExtensionSurface: ComponentType<ResourceExtensionSurfaceProps<any>>
}

export function getConsoleRuntime(): ConsoleRuntime {
  const runtime = getBusiness<{ console?: ConsoleRuntime }>().console
  if (!runtime) throw new Error('[modelsphere-plugin-sdk] Console runtime is not provided by the host')
  return runtime
}

export function apiFetch(input: string, init?: RequestInit): Promise<Response> { return getConsoleRuntime().apiFetch(input, init) }
export function request<T>(method: string, path: string, body?: unknown): Promise<T> { return getConsoleRuntime().request<T>(method, path, body) }
export function useAuth(): ConsoleAuthState { return getConsoleRuntime().useAuth() }
export function useConsolePermissions(): ConsolePermissionsState { return getConsoleRuntime().usePermissions() }
export function useCapabilities(): ConsoleCapabilityState { return getConsoleRuntime().useCapabilities() }
export function useModulePath(): (path: string) => string { return getConsoleRuntime().useModulePath() }
export function PermissionGuard(props: { permission: string; children: ReactNode; fallback?: ReactNode }): ReactNode {
  return (getHostSDK().React as typeof import('react')).createElement(getConsoleRuntime().PermissionGuard, props)
}
export function CopyButton(props: { text: string | (() => string); label?: string; className?: string }): ReactNode {
  return (getHostSDK().React as typeof import('react')).createElement(getConsoleRuntime().CopyButton, props)
}
export function formatDateTime(value: string | number | Date): string { return getConsoleRuntime().formatDateTime(value) }
export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string { return getConsoleRuntime().formatNumber(value, options) }
export function registerI18n(namespace: string, resources: Partial<Record<Locale, object>>): void { getConsoleRuntime().registerI18n(namespace, resources) }
export function getT(namespace: string): TFn { return getConsoleRuntime().getT(namespace) }
export function useT(namespace: string): TFn { return getConsoleRuntime().useT(namespace) }
export function useLocale(): string { return getHostSDK().useLocale() }
export function useShellLocale(): ReturnType<ConsoleRuntime['useLocale']> { return getConsoleRuntime().useLocale() }
export function tNodes(t: TFn, key: string, nodes: Record<string, ReactNode>, values?: Record<string, unknown>): ReactNode { return getConsoleRuntime().tNodes(t, key, nodes, values) }
export function useResourceExtensionData(resourceType: string, resources: readonly ExtensionResource[]): Map<string, LoadedResourceData> {
  return getConsoleRuntime().useResourceExtensionData(resourceType, resources)
}
export function useResourceActions(resourceType: string, resources: readonly ExtensionResource[]): (resourceKey: string, resource: unknown, action: string) => false | string {
  return getConsoleRuntime().useResourceActions(resourceType, resources)
}
export function evaluateResourceAction<T>(resourceType: string, resourceKey: string, resource: T, action: string, loaded?: LoadedResourceData): false | string {
  return getConsoleRuntime().evaluateResourceAction(resourceType, resourceKey, resource, action, loaded)
}
export function useResourcePresentations<T>(context: ResourceExtensionContextInput<T> | null, placement: string, requireBackendRead?: boolean): ResourcePresentation[] {
  return getConsoleRuntime().useResourcePresentations(context, placement, requireBackendRead)
}
export function ResourceExtensionSurface<T>(props: ResourceExtensionSurfaceProps<T>): ReactNode {
  return (getHostSDK().React as typeof import('react')).createElement(getConsoleRuntime().ResourceExtensionSurface, props)
}
export const useTranslation = useT
export const registerTranslations = registerI18n

export class ApiError extends Error {
  declare status: number
  constructor(status: number, message: string) {
    super(message)
    return new (getConsoleRuntime().ApiError)(status, message)
  }
  static [Symbol.hasInstance](value: unknown): boolean { return value instanceof getConsoleRuntime().ApiError }
}
