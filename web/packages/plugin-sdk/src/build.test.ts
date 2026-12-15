import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { writePluginCandidates } from './build'
import { HOST_SURFACES, sharedNames } from './shared-imports'

describe('shared host CodeMirror 6 surface', () => {
  it('collects CodeMirror 6 named imports for host externalization', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'plugin-shared-cm-'))
    try {
      mkdirSync(path.join(root, 'src'))
      writeFileSync(
        path.join(root, 'src', 'editor.tsx'),
        [
          'import { basicSetup } from "codemirror";',
          'import { Compartment, EditorState } from "@codemirror/state";',
          'import { EditorView, keymap } from "@codemirror/view";',
          'import { indentWithTab } from "@codemirror/commands";',
          'import { HighlightStyle } from "@codemirror/language";',
          'import { yaml } from "@codemirror/lang-yaml";',
          'import { tags } from "@lezer/highlight";',
          'export const ref = [basicSetup, Compartment, EditorState, EditorView, keymap, indentWithTab, HighlightStyle, yaml, tags];',
        ].join('\n'),
      )
      const names = sharedNames(path.join(root, 'src'), ts)
      expect([...names.codemirror]).toEqual(['basicSetup'])
      expect([...names['@codemirror/state']].sort()).toEqual(['Compartment', 'EditorState'])
      expect([...names['@codemirror/view']].sort()).toEqual(['EditorView', 'keymap'])
      expect([...names['@codemirror/commands']]).toEqual(['indentWithTab'])
      expect([...names['@codemirror/language']]).toEqual(['HighlightStyle'])
      expect([...names['@codemirror/lang-yaml']]).toEqual(['yaml'])
      expect([...names['@lezer/highlight']]).toEqual(['tags'])
      expect(HOST_SURFACES['@codemirror/view']).toBe('business.console.CodeMirror.view')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('plugin CSS candidates', () => {
  it('honors source patterns while leaving the default scan unchanged', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'plugin-candidates-'))
    try {
      mkdirSync(path.join(root, 'src'))
      writeFileSync(path.join(root, 'src', 'page.tsx'), '<div className="bg-red-500" />')
      writeFileSync(path.join(root, 'src', 'page.test.mjs'), 'const fixture = "bg-blue-500"')
      const read = () => JSON.parse(readFileSync(path.join(root, 'frontend', 'candidates.json'), 'utf8')) as string[]
      writePluginCandidates({ name: 'test', root })
      expect(read()).toEqual(expect.arrayContaining(['bg-red-500', 'bg-blue-500']))
      writePluginCandidates({ name: 'test', root, cssSourcePatterns: ['**/*.ts', '**/*.tsx'] })
      expect(read()).toContain('bg-red-500')
      expect(read()).not.toContain('bg-blue-500')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
