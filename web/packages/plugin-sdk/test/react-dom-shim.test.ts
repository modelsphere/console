import { afterEach, describe, expect, it, vi } from 'vitest'

const scope = globalThis as typeof globalThis & { __MODELSPHERE_SDK__?: unknown }
afterEach(() => { delete scope.__MODELSPHERE_SDK__; vi.resetModules() })

describe('ReactDOM host singleton', () => {
  it('delegates every public ReactDOM export to the host, including portals and flushSync', async () => {
    const ReactDOM = {
      browser: {},
      createPortal: vi.fn((children: unknown, container: unknown) => ({ children, container })),
      flushSync: vi.fn(<T>(callback: () => T) => callback()),
      preconnect: vi.fn(),
      prefetchDNS: vi.fn(),
      preinit: vi.fn(),
      preinitModule: vi.fn(),
      preload: vi.fn(),
      preloadModule: vi.fn(),
      requestFormReset: vi.fn(),
      useFormState: vi.fn(),
      useFormStatus: vi.fn(),
      unstable_batchedUpdates: vi.fn(),
      version: '19.2.8',
    }
    scope.__MODELSPHERE_SDK__ = { ReactDOM }
    const shim = await import('../src/react-dom-shim')
    expect(shim.default).toBe(ReactDOM)
    for (const name of Object.keys(ReactDOM)) {
      expect((shim as Record<string, unknown>)[name], name).toBe(ReactDOM[name as keyof typeof ReactDOM])
    }
    const callback = vi.fn(() => 42)
    expect(shim.flushSync(callback)).toBe(42)
    expect(callback).toHaveBeenCalledOnce()
    expect(shim.createPortal('node', 'container')).toEqual({ children: 'node', container: 'container' })
  })

  it('reports a missing ReactDOM surface immediately', async () => {
    scope.__MODELSPHERE_SDK__ = { React: {} }
    await expect(import('../src/react-dom-shim')).rejects.toThrow('ReactDOM is not provided by the host')
  })
})
