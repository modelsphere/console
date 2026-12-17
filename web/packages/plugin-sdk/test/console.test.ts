import * as React from 'react'
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { createPlugin } from '../src/core'
import {
  ApiError,
  CopyButton,
  PermissionGuard,
  ResourceExtensionSurface,
  apiFetch,
  evaluateResourceAction,
  getConsoleRuntime,
  registerTranslations,
  request,
  useCapabilities,
  useLocale,
  useResourceActions,
  useResourceExtensionData,
  useResourcePresentations,
  useShellLocale,
  useTranslation,
} from '../src/console'
import type { PlaygroundExternalTarget, PlaygroundTargetProvider, PluginDefinition, PluginOverviewWidget, PluginTopbarItem } from '../src'

const scope = globalThis as typeof globalThis & { __MODELSPHERE_SDK__?: unknown }
afterEach(() => { delete scope.__MODELSPHERE_SDK__ })

describe('generic console runtime', () => {
  it('preserves request arguments, typed responses and host errors', async () => {
    class HostApiError extends Error { constructor(public status: number, message: string) { super(message) } }
    const response = new Response('ok')
    const runtime = { apiFetch: vi.fn(async () => response), request: vi.fn(async () => ({ ready: true })), ApiError: HostApiError }
    scope.__MODELSPHERE_SDK__ = { business: { console: runtime } }
    const signal = new AbortController().signal
    expect(getConsoleRuntime()).toBe(runtime)
    expect(await apiFetch('/api/test', { signal })).toBe(response)
    expect(runtime.apiFetch).toHaveBeenCalledWith('/api/test', { signal })
    const value = await request<{ ready: boolean }>('POST', '/api/test', { name: 'test' })
    expect(value.ready).toBe(true)
    expect(runtime.request).toHaveBeenCalledWith('POST', '/api/test', { name: 'test' })
    const error = new ApiError(403, 'denied')
    expect(error).toBeInstanceOf(HostApiError)
    expect(new HostApiError(500, 'failed')).toBeInstanceOf(ApiError)
    expect(error.status).toBe(403)
  })

  it('renders host components without invoking them as plain functions', () => {
    const guard = vi.fn(() => null)
    const copy = vi.fn(() => null)
    const surface = vi.fn(() => null)
    scope.__MODELSPHERE_SDK__ = { React, business: { console: { PermissionGuard: guard, CopyButton: copy, ResourceExtensionSurface: surface } } }
    const guarded = PermissionGuard({ permission: 'read', children: 'content' }) as React.ReactElement
    const button = CopyButton({ text: 'copied' }) as React.ReactElement
    const slot = ResourceExtensionSurface({ resourceType: 'inference-service', resourceKey: 'ns/svc', resource: {}, placement: 'resource.badges' }) as React.ReactElement
    expect(guarded.type).toBe(guard)
    expect(button.type).toBe(copy)
    expect(slot.type).toBe(surface)
    expect(guard).not.toHaveBeenCalled()
    expect(copy).not.toHaveBeenCalled()
    expect(surface).not.toHaveBeenCalled()
  })

  it('delegates resource extension consumers to the host console runtime', () => {
    const loaded = new Map([['ns/svc', { extensions: [{ plugin: 'canary', id: 'owner' }], values: [{ locked: true }] }]])
    const evaluator = vi.fn(() => 'managed by canary')
    const presentations = [{ key: 'canary:tab', content: 'tab-body', tab: { title: 'Canary' } }]
    const runtime = {
      useResourceExtensionData: vi.fn(() => loaded),
      useResourceActions: vi.fn(() => evaluator),
      evaluateResourceAction: vi.fn(() => 'blocked'),
      useResourcePresentations: vi.fn(() => presentations),
    }
    scope.__MODELSPHERE_SDK__ = { business: { console: runtime } }
    const resources = [{ resourceKey: 'ns/svc', resource: { name: 'svc' } }]
    expect(useResourceExtensionData('inference-service', resources)).toBe(loaded)
    expect(useResourceActions('inference-service', resources)).toBe(evaluator)
    expect(evaluateResourceAction('inference-service', 'ns/svc', { name: 'svc' }, 'delete', loaded.get('ns/svc'))).toBe('blocked')
    expect(useResourcePresentations({ resourceType: 'catalog-model', resourceKey: 'm', resource: {} }, 'resource.tabs', true)).toBe(presentations)
    expect(runtime.useResourceExtensionData).toHaveBeenCalledWith('inference-service', resources)
    expect(runtime.useResourceActions).toHaveBeenCalledWith('inference-service', resources)
    expect(runtime.evaluateResourceAction).toHaveBeenCalledWith('inference-service', 'ns/svc', { name: 'svc' }, 'delete', loaded.get('ns/svc'))
    expect(runtime.useResourcePresentations).toHaveBeenCalledWith({ resourceType: 'catalog-model', resourceKey: 'm', resource: {} }, 'resource.tabs', true)
  })

  it('delegates useCapabilities to the host console runtime', () => {
    const state = { data: { swiss: { configured: true, canRead: true, canWrite: true } }, loading: false, failed: false, stale: false, retry: vi.fn() }
    const runtime = { useCapabilities: vi.fn(() => state) }
    scope.__MODELSPHERE_SDK__ = { business: { console: runtime } }
    expect(useCapabilities()).toBe(state)
    expect(runtime.useCapabilities).toHaveBeenCalledOnce()
  })

  it('keeps string SDK locale and object shell locale distinct and delegates translations', () => {
    const locale = { locale: 'en-US', setLocale: vi.fn() }
    const t = vi.fn((key: string) => key)
    const registerI18n = vi.fn()
    const useT = vi.fn(() => t)
    scope.__MODELSPHERE_SDK__ = { useLocale: () => 'en-US', business: { console: { useLocale: () => locale, useT, registerI18n } } }
    expect(useLocale()).toBe('en-US')
    expect(useShellLocale()).toBe(locale)
    expect(useTranslation('test')).toBe(t)
    const resources = { 'en-US': { title: 'Test' } }
    registerTranslations('test', resources)
    expect(registerI18n).toHaveBeenCalledWith('test', resources)
  })

  it('forwards generic extensions and navigation metadata through plugin registration', () => {
    const registerPlugin = vi.fn()
    scope.__MODELSPHERE_SDK__ = { registerPlugin, apiClient: {} }
    const definition: PluginDefinition = {
      name: 'test', version: '1.0.0', displayName: 'Test',
      menus: [{ name: 'test', path: '/test', scope: 'platform', section: 'compute', i18nKey: 'menu.test' }],
      topbarItems: [{ id: 'test', label: 'Test', to: '/test' }],
      overviewWidgets: [{ id: 'test', component: () => null }],
      playgroundTargets: [{ id: 'test', load: async () => [] }],
      translations: { 'en-US': { title: 'Test' } },
    }
    createPlugin(definition)
    expect(registerPlugin).toHaveBeenCalledWith(expect.objectContaining({
      topbarItems: definition.topbarItems, overviewWidgets: definition.overviewWidgets,
      playgroundTargets: definition.playgroundTargets, translations: definition.translations,
      menus: [expect.objectContaining({ section: 'compute', i18nKey: 'menu.test' })],
    }))
  })

  it('preserves omitted menu order so the host can use section reference positions', () => {
    const registerPlugin = vi.fn()
    scope.__MODELSPHERE_SDK__ = { registerPlugin, apiClient: {} }
    createPlugin({
      name: 'menu-order', version: '1.0.0', displayName: 'Menu order',
      menus: [
        { name: 'section-default', path: '/default', scope: 'platform', section: 'compute' },
        { name: 'unsectioned-default', path: '/other', scope: 'platform' },
        { name: 'section-first', path: '/first', scope: 'platform', section: 'compute', order: 0 },
        { name: 'section-last', path: '/last', scope: 'platform', section: 'compute', order: 25 },
      ],
    })
    expect(registerPlugin).toHaveBeenCalledWith(expect.objectContaining({ menus: [
      expect.objectContaining({ name: 'section-default', order: undefined }),
      expect.objectContaining({ name: 'unsectioned-default', order: undefined }),
      expect.objectContaining({ name: 'section-first', order: 0 }),
      expect.objectContaining({ name: 'section-last', order: 25 }),
    ] }))
  })

  it('exports generic contribution contracts without business model types', () => {
    expectTypeOf<PluginDefinition['topbarItems']>().toEqualTypeOf<PluginTopbarItem[] | undefined>()
    expectTypeOf<PluginDefinition['overviewWidgets']>().toEqualTypeOf<PluginOverviewWidget[] | undefined>()
    expectTypeOf<PluginDefinition['playgroundTargets']>().toEqualTypeOf<PlaygroundTargetProvider[] | undefined>()
    expectTypeOf<PlaygroundTargetProvider['load']>().returns.toEqualTypeOf<Promise<PlaygroundExternalTarget[]>>()
    expectTypeOf<PlaygroundTargetProvider['load']>().parameters.toEqualTypeOf<[{ signal?: AbortSignal }]>()
  })
})
