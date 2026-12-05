# @modelsphere/ui

The ModelSphere UI kit: shadcn components on [Base UI](https://base-ui.com), a resource table, page banner, confirm dialog and select, the design tokens as a Tailwind preset, and the components' own strings in zh-CN and en-US.

It is a fork of the parts of Rise Global's design system (`rise-global/design`, commit `684df9fc`) that the ModelSphere console uses, published with approval. The files listed in [rise.lock.json](./rise.lock.json) now track a pinned Rise Global commit. Other components retain their existing ModelSphere adaptations.

A second batch came from `rise-global/design` commit `f9c21d1b`, also with approval, for the inferences pages:

| Components | Local changes |
|---|---|
| `ui/sheet`, `ui/combobox`, `ui/input-group`, `FormSection`, `FloatingField` and its `Field*`, `NumberField`, `FieldRepeater`, `FieldHint` | `FieldHierarchy` removed (no hierarchy select here); `FormSection`'s chevron is lucide's, not the icon registry's |
| `DetailHeader`, `PanelTabs`, `SectionCard`, `PropertyList`, `StatusIndicator`, `LoadingBlock` | none |
| `FilterSelect`, `FilterDivider` | none |
| `CodeBlock`, `CodeToolbar`, `CodeViewSheet` | `CodeViewSheet` shows a `CodeBlock`: the Monaco editor loads from the internet and is not forked |
| `useDirty`, `useAnchorNav`, `useScrollShadow` | none |

`EmptyState` and its state model come from `rise-global/design` commit `2be16f2c7bfa43e8dc2e5a90f936008d963888e4` for the Global plugin host contract. The rendering function is split for readability; state selection and action behavior are unchanged. Its model tests use this repository's Vitest runner.

| | |
|---|---|
| Delivered as | TypeScript source, not built. The consumer's bundler compiles it and the consumer's Tailwind generates its CSS |
| Lives in | `console/web/packages/ui` until a second ModelSphere UI needs it; then it moves to its own repository as is (it imports nothing from the console) |
| Peer | React 19, Tailwind CSS 4 |

## Contents

| Layer | What |
|---|---|
| `src/components/ui/` | shadcn (base-nova) components; local patches are listed at the top of each file |
| `src/components/` | composites: `ResourceTable`, `PageBanner`, `ConfirmDialog`, `DataSelect`, `RefreshButton`, `CopyButton`, `Spinner`, `TypeToConfirm`; forms (`FloatingField`, `FormSection`, `FieldRepeater`), detail pages (`DetailHeader`, `PanelTabs`, `SectionCard`, `PropertyList`, `StatusIndicator`), filters, code views |
| `src/locales/` | component strings, `ui.zh-CN.ts` (source) and `ui.en-US.ts` (typed `typeof zhCN`, so a missing or extra key fails `tsc`) |
| `src/i18n/` | the string store; `i18n-host.ts` is the host's entry |
| `tokens/` | colours (OKLCH), radius, shadows, fonts, motion; `tailwind-preset.cjs` |
| `styles/base.css` | Base UI's `data-*` variants, focus and cursor rules, and component stylesheet imports |
| `styles/components/` | Complex component styles in `@layer components`; `ms-` classes with utility overrides |

Style changes follow the [Tailwind and component style rules](../../../docs/development/coding-conventions.md#tailwind-and-component-styles).

See the [design decisions for Swiss pages](../../../docs/swiss-design.md) for the history and rationale behind theme colors, resource names, and segmented choices.

## Updating the Rise baseline

From `web/`, run `npm run ui:check` to verify the tracked files offline, or append `-- --upstream /path/to/rise-global` to compare them with the pinned Git objects. CI runs the offline check. To upgrade, edit the commit in the lock, then run:

```sh
node packages/ui/scripts/rise-sync.mjs --sync --upstream /path/to/rise-global
npm run ui:check
npm run typecheck
npm test
```

Review the resulting diff together with the lock. Its replacements adapt CommonJS extensions, local imports and the existing PageBanner collapsible prop. Upstream comments are copied by default. For files with reviewed comment edits, the source hash requires a fresh review when the upstream file changes. Keep functional descriptions, design decisions, TODOs and known limitations. Remove discussion and iteration history. Shared tokens and components come from `design/`. Console selects the blue theme and applies the minimal-gradient palette to its minimal layout.

| Pattern | Rise example in the pinned extension repository | Console page |
|---|---|---|
| List | `plugins/design-system/src/pages/DemoListPage.tsx` | [InferenceList](../../src/modules/inferences/InferenceList.tsx) |
| Detail | `plugins/design-system/src/pages/DemoDetailPage.tsx` | [InferenceDetail](../../src/modules/inferences/InferenceDetail.tsx) |
| Form | `plugins/design-system/src/sheets/deploy-model.tsx` | [DeploySheet](../../src/modules/inferences/components/DeploySheet.tsx) |

Use [Rise page patterns](https://github.com/theriseunion/rise-global/blob/c1ff1756ea863434bb94a681f903fa5725ac4af8/design/PATTERNS.md) for layout and interaction. For the list, compare the page banner outside the padded table, deployment action in the toolbar, scrollable table body and bottom pagination. Exercise loading, empty and populated states under the same layout, locale, density and viewport. Console uses server pagination and its existing permission checks.

## Use

```css
/* the app's CSS entry */
@import "tailwindcss";
@import "@modelsphere/ui/base.css";
@config "../tailwind.config.ts";
```

```ts
// tailwind.config.ts
import preset from "@modelsphere/ui/tailwind-preset";
export default {
  presets: [preset],
  content: ["./src/**/*.{ts,tsx}", "./node_modules/@modelsphere/ui/src/**/*.{ts,tsx}"],
};
```

```tsx
import { Button, PageBanner, ResourceTable } from "@modelsphere/ui";
```

## Shared list and detail behavior

Plugins import these APIs from `@modelsphere/ui`; they do not depend on Console modules or its router.

| API | Contract |
|---|---|
| `DetailLoadState` | Keeps the detail title, back action and controlled tabs visible. Omit `situation` for a `LoadingBlock`; pass `error`, `forbidden` or `unavailable` for an `EmptyState`. `onRetry` supplies the retry action. Labels and messages come from the caller; built-in state labels use UI i18n. |
| `useListState(list, entry, initial)` | Returns `[value, setValue]`, including functional updates. `list` identifies the list and `entry` identifies the navigation history entry, such as React Router's `location.key`. Remounting the latest entry restores search, pagination, sorting, column visibility and expanded keys. A new entry or list starts with its own defaults. Only the latest entry per list is cached in memory; browser reloads and older history entries are not persisted. Do not store credentials or server data in this view state. |
| `ResourceTable` → `expandable.trigger: "hover"` | Opt-in mouse preview after 500 ms; leaving closes it after 180 ms. Moving into the panel or keeping focus inside it leaves it open. Preview does not call `onExpandedChange` or change controlled keys. Explicitly expanded rows remain open; `mode: "single"` temporarily replaces the pinned row and restores it on leave. Click expansion remains the default, and buttons remain available for keyboard and touch users. |

```tsx
const [view, setView] = useListState("model-services", location.key, {
  search: "", page: 1, expanded: [] as string[],
});

<ResourceTable
  data={services} columns={columns} rowKey="id"
  expandable={{
    trigger: "hover",
    expandedKeys: view.expanded,
    onExpandedChange: (expanded) => setView((previous) => ({ ...previous, expanded })),
    render: (service) => <MemberList service={service} />,
  }}
/>
```


## Languages

Components render their built-in text (pagination, empty states, confirm buttons, placeholders) through a store the host plugs its i18n into. Without it they render Chinese.

```ts
import { configureUiI18n, uiLocales } from "@modelsphere/ui/i18n-host";

i18n.addResourceBundle("zh-CN", "ui", uiLocales["zh-CN"]);
i18n.addResourceBundle("en-US", "ui", uiLocales["en-US"]);

configureUiI18n({
  t: (locale, key, vars) => i18n.getFixedT(locale, "ui")(key, vars), // ICU messages
  subscribe: (cb) => { i18n.on("languageChanged", cb); return () => i18n.off("languageChanged", cb); },
  getLocale: () => i18n.language,
});
```

- The locale is passed in by the component, not read from the host: server rendering and the first hydrated frame are always zh-CN.
- A text prop the caller passes wins; an explicit `""` is kept, not replaced by the default.
- The package does not depend on i18next; any ICU renderer works.

Adding or changing a component string:

1. add the key to `ui.zh-CN.ts`, then `ui.en-US.ts`;
2. in a component, `const t = useUiT()` (one function per locale, safe in hook deps); outside React, `uiT()` at call time, never at module top level; keys in module-level tables go through `uiKey()`;
3. `src/i18n/usage.test.ts` checks keys exist, variables are passed, and nothing is looked up at import time.

## Tests

From the console's `web/`: `npx vitest run packages/ui` and `npx tsc -p packages/ui`.
