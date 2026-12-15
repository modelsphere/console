# Generic Console extensions

`createPlugin` forwards optional contributions to the host registry.

| Field | Contract |
| --- | --- |
| `topbarItems` | Stable `id`, `label`, `to`; optional `i18nKey`, icon name, `permission`, `order` |
| `overviewWidgets` | Stable `id`, React `component` receiving `{ session?: ReactNode }`; optional `permission`, `order` |
| `translations` | Locale to flat translation-key/string map, registered under the plugin namespace |
| `playgroundTargets` | Providers with `load({ signal })` returning generic targets; optional permission, ordering and catalog/manage links |
| Menu `section`, `i18nKey` | Host navigation placement and translation key |

`PlaygroundExternalTarget` identifies a model with `id`, `modelName`, `label` and `status` (`ready` or `unavailable`). Optional fields supply routing, detail links, group labels, badges and metadata. Providers own their backend model mapping; the new provider contract contains no backend-specific types.

```text
createPlugin -> host registry -> permission-filtered shell contributions
provider.load({ signal }) -> model targets -> playground picker
```

## Shared host runtime

- The build preset aliases `react` and `react-dom` to separate SDK shims. ReactDOM delegates its public exports, including `createPortal` and `flushSync`, to the host's `ReactDOM` namespace.
- Generic shell capabilities live under `business.console`; `getConsoleRuntime()` provides their typed contract.
- Named SDK exports forward authenticated fetch/request, auth and permissions, module paths, shared components, translation and formatting calls to this runtime.
- `usePermissions()` retains the SDK `{ hasPermission, loading }` contract. `useConsolePermissions()` exposes the shell `{ has, username? }` contract.
- `useLocale()` returns the SDK language string. `useShellLocale()` returns `{ locale, setLocale }`.
- `useTranslation` aliases `useT`; `registerTranslations` aliases `registerI18n`.
- `ApiError` constructs host errors and recognizes host errors through `instanceof`, preserving error checks across plugin bundles.

The host must initialize these surfaces before loading plugins. Optional extensions require a host that implements their corresponding registry consumers.

## Console placement rules

| Contribution | Resolution |
| --- | --- |
| Menu `section` | Existing host group key: `inferences`, `playground`, `polaris`, `resources`, `accessControl`, `system`, `docs`. Unknown keys fail registration. Children inherit the parent section. |
| Menu `order` | Numeric position relative to the host group's zero-based reference positions, including unavailable entries. Omitted order preserves an explicit reference position, or appends an unreferenced contribution at 999. |
| Menu `i18nKey` | Explicit key in the plugin namespace, or a fully qualified `namespace:key`; missing translations fall back to `title`. |
| `topbarItems` | Filter by permission, deduplicate exact `to` paths (built-ins win, then first visible contribution), then sort by order, default 999. |
| `overviewWidgets` | Filter by permission, deduplicate global IDs (built-in module IDs win, then first visible contribution), then sort by order, default 999. Each plugin widget has its own error boundary. |
| Overview session | First built-in overview keeps the session prop; without a built-in overview, the shell renders the session separately. |
| `translations` | Added under the plugin's ID during registration and restored on registration rollback. |
| `playgroundTargets` | Provider targets merge with `/v1/models`. Ready provider models suppress duplicate router models; distinct provider routes and ready router models with unavailable provider counterparts remain selectable. Without providers, only router models are listed. |

Provider permissions are applied before loading; permission and registration changes participate in the query cache key. Successful sources survive another source's failure (logged); an error is returned when all sources fail. Cancellation is forwarded to providers and router requests. Selection IDs are namespaced by plugin/provider; only the target's optional `route` is sent as the routing header. Provider registration participates in plugin rollback.

## Console core after extraction

- Deployment editors and backend policy interpretation belong to plugins; the host SDK exposes no domain editor capability.
- The model, resources and system section IDs remain stable. Plugins supply their entries and numeric order; empty groups are omitted.
- Overview widgets and topbar destinations are plugin contributions. Core Home remains usable with no widgets.
- Provider `detailPath`, `catalogPath` and `managePath` supply navigation destinations. Core has no deployment-route defaults.
- The legacy image preset helper retains container and application targets only; model plugins own their creation links.
