# Console and plugin page guidelines

Start with the list, detail, or form example closest to the page you are building. Console applies theme preferences to the page root. `@modelsphere/ui` supplies tokens and shared components. The feature module or plugin owns the data, permissions, and behavior.

## 1. Use the shared design system

| Where you are working | How to use the design system | Reference |
| --- | --- | --- |
| Console feature module | Import named components from `@modelsphere/ui`. The host supplies the base styles, Tailwind preset, and theme preferences. | [Inference list](../../web/src/modules/inferences/InferenceList.tsx) |
| Remote plugin | Use the same named imports and build with `definePluginConfig`. The SDK resolves UI imports to the host instance, so plugin components share the host theme and table filter context. Compile the plugin’s own Tailwind classes with the shared preset, scope its selectors, and ship the generated CSS with the plugin. | [Plugin development and CSS delivery](plugins.md) · [SDK shared imports](../../web/packages/plugin-sdk/src/shared-imports.ts) |
| Shared UI package | Consult the pinned Rise revision for tokens, component source, and page examples. The lockfile’s `files` entries identify each synchronized source, destination, and local adaptation. Use ModelSphere’s public API for other composite components. | [Rise lockfile](../../web/packages/ui/rise.lock.json) · [UI package and page examples](../../web/packages/ui/README.md) |

## 2. Choose tokens by meaning

Interactive emphasis follows the selected accent. Status and result colors communicate the same meaning across themes.

| Purpose | Tokens and components | Model service example |
| --- | --- | --- |
| Action, selection, or related item | Use `text-primary` for links, the default `Button` for the primary action, and the component’s `ring` for keyboard focus. Use a light primary fill and a translucent primary border for local emphasis. | An A100 hardware tag normally uses `Badge variant="outline"`. When it matches an instance, use primary for the text, 50% primary for the border, and 10% primary for the fill. |
| Row associated with the active item | Blend the accent with the card background. Associated rows use `color-mix(in oklab, var(--primary) 6%, var(--card))`. Increase the primary share to 10% on direct hover. | Focusing an A100 tag highlights the A100 instances in that service. Switching to a violet theme changes both the tag and the row highlight. |
| Attribute, runtime status, or business result | Use a neutral `outline` badge for a model or category, a labeled `StatusIndicator` for runtime status, and a semantic `Badge` variant for a result. | A ready service uses the success color. A tuned recipe uses `success` for positive, zero, or unspecified uplift. Negative uplift uses `warning`. |
| Surfaces, text, spacing, and corners | Use `bg-surface-page` and `bg-card` for surfaces, `text-foreground` for body text, and `text-muted-foreground` for secondary text. Use component size variants and the preset’s spacing, radius, and typography scales. | Plugin pages inherit color mode, density, and corner radius from the host. |

Test the distinction by switching from orange to violet. Service links, focus indicators, and associated row highlights should change together. Uplift should remain identifiable from its label and semantic color. [Theme variables](../../web/src/shell/theme/contract.ts) · [Table row styling](../../web/packages/ui/src/components/resource-table.tsx)

## 3. Reuse the page layout

| Page | Layout and behavior | Example |
| --- | --- | --- |
| Resource list | Place `PageBanner` above the content area containing `ResourceTable`. Put search and `FilterSelect` in `filters` and the create or deploy action in `toolbarLeft`. Let the table handle refresh, column visibility, and pagination. The name and Details action open the same route with the resource identifier and namespace. The disclosure control expands child rows. | [InferenceList](../../web/src/modules/inferences/InferenceList.tsx) |
| Resource detail | Put the name, status, back navigation, and primary actions in `DetailHeader`. Use `Tabs`, `PanelTabs`, and `TabsContent` for multiple sections. Use `SectionCard` and `PropertyList` for overview fields and `ResourceTable` for members. | [InferenceDetail](../../web/src/modules/inferences/InferenceDetail.tsx) |
| Create or edit drawer | Put the title and description in `SheetHeader`. `SheetBody` supplies standard padding and a scroll area. `SheetFooter` adds a top border and aligns actions to the right, wrapping them when space is limited. The page handles validation, unsaved changes, permissions, and submission results. | [DeploySheet](../../web/src/modules/inferences/components/DeploySheet.tsx) |

In this list layout, the page filters `rows` by `query` and supplies the columns, labels, and action permissions.

```tsx
import { Button, Input, PageBanner, ResourceTable } from "@modelsphere/ui";

// Return this layout from the page component.
<div className="flex h-full min-h-0 flex-col bg-surface-page">
  <PageBanner title={title} />
  <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-4">
    <ResourceTable
      height="fill"
      toolbarLayout="inline"
      rowKey="id"
      columns={columns}
      data={rows}
      loading={loading}
      filters={
        <Input type="search" placeholder={searchLabel} value={query}
          onChange={(event) => setQuery(event.currentTarget.value)} />
      }
      toolbarLeft={canCreate && <Button onClick={openCreate}>{createLabel}</Button>}
    />
  </div>
</div>
```

- Give the parent a height and the content area `min-h-0` so the table body can scroll. For server-side pagination, pass `mode="remote"`, the current page, page size, total count, and page change handler. Return to the first page when filters change.
- The shared search input expands on focus and respects the system’s reduced-motion preference. The page manages the query, available and selected filters, and clear action. [Filter input](../../web/packages/ui/src/components/ui/input.tsx)
- Apply the plugin’s configured prefix to its own layout classes. For example, the model service plugin uses `fleet:flex` for `flex`. Host components such as `ResourceTable` and `Input` accept the same props in either context.

### Loading states

The shell centers `LoadingBlock` while discovering plugins, resolving the session, or loading a route. Use the same component in the available content area while fetching a detail record. It renders the theme-colored indicator with a localized accessible name. Omit visible loading text for page waits.

When refreshing content that is already visible, place `LoadingOverlay` in a positioned container. For a `ResourceTable`, pass the fetching state and keep the existing rows during pagination. The table handles initial row skeletons and the refresh progress bar. Section and chart skeletons belong to their own containers. Keep action-specific progress on the button or task that started it.

## 4. Keep business logic with its owner

Start by listing a component’s props. If a title, value, visual state, slots, and callbacks describe its behavior, reuse a shared component or extract presentation shared by multiple callers into `@modelsphere/ui`. Keep resource interpretation, API calls, permission checks, route construction, and parent–child matching in the plugin or Console feature module that owns them.

| Interaction | Shared UI | Feature or plugin |
| --- | --- | --- |
| Open details from a resource name | `ResourceNameCell` and `ValueText` handle names, identifiers, truncation, and copying. | Build the destination from the resource name and namespace. Use it for both the name link and the action column, and preserve keyboard navigation. |
| Highlight instances from a hardware tag | `Badge` supplies the tag shape and variants. `ResourceTable` supplies the expanded row area. | The model service plugin’s `HardwareTag` and `FleetHardwareProvider` match the active service, hardware model, and member in response to pointer or keyboard input. |
| Show recipe tuning or change a service’s power state | `Badge`, `StatusIndicator`, `Button`, and the confirmation dialog render the controls and feedback. | Interpret uplift and lifecycle state to determine color, wording, available actions, permissions, and requests. |

The model service plugin can use one tuning badge in its list, quick-create flow, and deployment confirmation. The caller determines whether the recipe is tuned. The shared badge renders the chosen variant.

```tsx
import { Badge } from "@modelsphere/ui";

// The plugin supplies a localized label, such as "Tuned" or "Tuned -3%".
function TuningBadge({ uplift, label }: { uplift?: number; label: string }) {
  const variant = uplift !== undefined && uplift < 0 ? "warning" : "success";
  return <Badge variant={variant}>{label}</Badge>;
}
```

When adding a shared capability, check that the UI package exports it and that the target Console host supplies that version. [UI exports](../../web/packages/ui/src/index.ts) · [Host UI integration](../../web/src/shell/global-sdk/host.tsx)

## 5. Verify the change

| Change | Checks |
| --- | --- |
| Locked token or component | Run `npm run ui:check` from `console/web`. To compare against a local Rise checkout, run `npm run ui:check -- --upstream /path/to/rise-global`. Review the pinned revision and local adaptations in the diff. |
| Console or plugin page | Run the project’s type check and build. Check links, focus indicators, and status colors with two accents and in dark mode. Use the search field, name links, and disclosure controls with a keyboard. Exercise loading, error, empty, and populated list states, plus scrolling and pagination on a narrow screen. |
| Remote plugin styles | Open the installed plugin in a local Console and verify that the host serves the updated JavaScript and CSS. Keep the same service visible while switching themes and check that its tag and associated row highlight change together. |
