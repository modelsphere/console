# Shared Console libraries

`definePluginConfig` rewrites these package imports to Console's host SDK, so plugins reuse the host libraries instead of bundling copies.

| Package | Host SDK namespace |
| --- | --- |
| `react-router` | `business.console.Router` |
| `@tanstack/react-query` | `business.console.Query` |
| `@modelsphere/ui` | `ui` |
| `recharts` | `Recharts` |
| `yaml` | `YAML` |
| `tailwind-merge` | `TailwindMerge` |
| `clsx` | `Clsx` |

The host exposes the complete library namespaces. Plugin source uses named imports; `clsx` also supports default imports, including mixed default and named imports. Type-only imports are ignored. Namespace imports (`import * as ...`) remain unsupported by the build preset.

```ts
import { Area, ComposedChart } from 'recharts'
import { parse, stringify } from 'yaml'
import { twMerge } from 'tailwind-merge'
import clsx, { clsx as namedClsx } from 'clsx'
```

Resolution uses `window.__MODELSPHERE_SDK__`, then the compatibility aliases `window.__GLOBAL_SDK__` and `window.__RISE_SDK__`. Deploy the updated Console host before loading plugins built against these added namespaces. Import discovery scans `cssSource` (default `src`).
