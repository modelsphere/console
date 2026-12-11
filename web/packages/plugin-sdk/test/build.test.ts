import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { readChartVersion } from '../src/build'

// definePluginConfig 本身要在 tsup 配置上下文里跑（依赖 tsup 的 defineConfig），
// 这里只测它新增的、能独立验证的那部分：从 Chart.yaml 读版本号。
// project#341：这个值此前是插件里手写的字面量，49 个插件里 48 个跟 Chart.yaml 对不上。

let dir: string | undefined

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = undefined
})

function writeChart(content: string): string {
  dir = mkdtempSync(path.join(tmpdir(), 'plugin-sdk-chart-'))
  writeFileSync(path.join(dir, 'Chart.yaml'), content)
  return dir
}

describe('readChartVersion', () => {
  it('读出裸写的 version', () => {
    const root = writeChart('apiVersion: v2\nname: rise-plugin-demo\nversion: 0.1.151\n')
    expect(readChartVersion(root, 'demo')).toBe('0.1.151')
  })

  it('读出带引号的 version（防将来手滑加引号）', () => {
    const root = writeChart('apiVersion: v2\nversion: "1.2.3"\n')
    expect(readChartVersion(root, 'demo')).toBe('1.2.3')
  })

  it('忽略行内注释', () => {
    const root = writeChart('apiVersion: v2\nversion: 0.2.0 # bumped for foo\n')
    expect(readChartVersion(root, 'demo')).toBe('0.2.0')
  })

  it('不会被别的键下面缩进的 version 骗到（如 dependencies 列表里的子 chart 版本）', () => {
    const root = writeChart(
      'apiVersion: v2\n' +
        'dependencies:\n' +
        '  - name: sub\n' +
        '    version: 9.9.9\n' +
        'version: 0.1.0\n',
    )
    expect(readChartVersion(root, 'demo')).toBe('0.1.0')
  })

  it('Chart.yaml 不存在时抛出明确错误', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'plugin-sdk-chart-'))
    expect(() => readChartVersion(dir!, 'demo')).toThrow(/找不到.*Chart\.yaml/)
  })

  it('Chart.yaml 里没有 version 字段时抛出明确错误', () => {
    const root = writeChart('apiVersion: v2\nname: rise-plugin-demo\n')
    expect(() => readChartVersion(root, 'demo')).toThrow(/没有顶层 version/)
  })
})

describe('shared host library imports', () => {
  it.each(['__MODELSPHERE_SDK__', '__GLOBAL_SDK__', '__RISE_SDK__'])('rewrites named and default imports through %s without bundling libraries', async (alias) => {
    const { createRequire } = await import('node:module')
    const require = createRequire(import.meta.url)
    const { build } = createRequire(require.resolve('tsup'))('esbuild')
    const { runInNewContext } = await import('node:vm')
    const { definePluginConfig } = await import('../src/build')
    const { vi } = await import('vitest')
    dir = mkdtempSync(path.join(process.cwd(), '.shared-imports-test-'))
    writeFileSync(path.join(dir, 'Chart.yaml'), 'version: 1.0.0\n')
    writeFileSync(path.join(dir, 'default.ts'), `import clsx from 'clsx'; export const defaultOnly = clsx` )
    const entry = path.join(dir, 'index.ts')
    writeFileSync(entry, `
      import { defaultOnly } from './default'
      import { Area, ComposedChart } from 'recharts'
      import { parse, stringify } from 'yaml'
      import { twMerge } from 'tailwind-merge'
      import clsx, { clsx as namedClsx } from 'clsx'
      import { default as aliasedClsx } from 'clsx'
      import type { AreaProps } from 'recharts'
      import { type ClassValue } from 'clsx'
      import { useLocation } from 'react-router'
      import { useQuery } from '@tanstack/react-query'
      import { Button } from '@modelsphere/ui'
      window.result = { defaultOnly, Area, ComposedChart, parse, stringify, twMerge, clsx, namedClsx, aliasedClsx, useLocation, useQuery, Button }
    `)
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir)
    const config = definePluginConfig({ name: 'shared-libraries', entry, cssSource: '.' }) as import('tsup').Options
    cwd.mockRestore()
    expect(config.noExternal).toEqual(expect.arrayContaining(['recharts', 'yaml', 'tailwind-merge', 'clsx']))
    const result = await build({
      entryPoints: [entry], bundle: true, write: false, format: 'iife', platform: 'browser',
      metafile: true, plugins: config.esbuildPlugins,
    })
    expect(Object.keys(result.metafile!.inputs).some(file => file.includes('node_modules'))).toBe(false)
    expect(result.outputFiles[0].text.length).toBeLessThan(5000)
    const shared = {
      Recharts: { Area: () => null, ComposedChart: () => null },
      YAML: { parse: () => ({}), stringify: () => '' },
      TailwindMerge: { twMerge: () => '' },
      Clsx: { default: () => '', clsx: () => '' },
      business: { console: { Router: { useLocation: () => ({}) }, Query: { useQuery: () => ({}) } } },
      ui: { Button: () => null },
    }
    const window = { [alias]: shared, result: {} }
    runInNewContext(result.outputFiles[0].text, { window })
    expect(window.result).toEqual({
      ...shared.Recharts, ...shared.YAML, ...shared.TailwindMerge,
      defaultOnly: shared.Clsx.default, clsx: shared.Clsx.default, namedClsx: shared.Clsx.clsx, aliasedClsx: shared.Clsx.default,
      ...shared.business.console.Router, ...shared.business.console.Query, ...shared.ui,
    })
  })
})
