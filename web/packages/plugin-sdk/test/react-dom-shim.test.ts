import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'

const scope = globalThis as typeof globalThis & { __MODELSPHERE_SDK__?: unknown }
afterEach(() => { delete scope.__MODELSPHERE_SDK__; vi.resetModules() })

describe('ReactDOM host singleton', () => {
  it('delegates every public ReactDOM export to the host, including portals and flushSync', async () => {
    const ReactDOM = createRequire(import.meta.url)('react-dom')
    scope.__MODELSPHERE_SDK__ = { ReactDOM }
    const shim = await import('../src/react-dom-shim')
    expect(shim.default).toBe(ReactDOM)
    for (const name of Object.keys(ReactDOM).filter(name => !name.startsWith('__'))) {
      expect((shim as Record<string, unknown>)[name], name).toBe(ReactDOM[name])
    }
    const callback = vi.fn(() => 42)
    expect(shim.flushSync(callback)).toBe(42)
    expect(callback).toHaveBeenCalledOnce()
  })

  it('reports a missing ReactDOM surface immediately', async () => {
    scope.__MODELSPHERE_SDK__ = { React: {} }
    await expect(import('../src/react-dom-shim')).rejects.toThrow('ReactDOM is not provided by the host')
  })
})
