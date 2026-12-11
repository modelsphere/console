import type { ComponentType, ReactNode } from 'react'
import { getBusiness, getHostSDK } from './host'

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
export interface ConsoleRuntime {
  apiFetch: (input: string, init?: RequestInit) => Promise<Response>
  request: <T>(method: string, path: string, body?: unknown) => Promise<T>
  ApiError: new (status: number, message: string) => Error & { status: number }
  useAuth: () => ConsoleAuthState
  usePermissions: () => ConsolePermissionsState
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
