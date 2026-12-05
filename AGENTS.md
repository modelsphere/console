# Notes for agents

## Comments

- Write source comments in English. Preserve functional descriptions, design conclusions, public API contracts, compatibility constraints, open TODOs and known limitations when removing implementation history.
- No narrative paragraphs above functions, no package essays, no restating the next line.
- Rationale belongs in `docs/swiss-design.md`, not in source. Code goes stale silently; the doc can be edited.

## Formatting

- No 80-column limit. Wrap where it reads well; `gofmt` and `prettier` decide the rest.
- Go: `gofmt -w`. Web: `npm run typecheck` before claiming done.
- Web class lists: at most 12 utility classes per JSX element, counting combined `cn()` fragments. No giant lists hidden by wrapping or constants. Use components for reuse, CVA for real variants, and component CSS for complex states/selectors; see [Tailwind rules](docs/development/coding-conventions.md#tailwind-and-component-styles).

## Docs and long comments

When something genuinely needs explaining, structure it:

- Lists over paragraphs.
- Tables for "this maps to that".
- A workflow graph for anything sequential:

```
compose -> diff -> apply -> status
             ^                 |
             +--- re-diff <----+   (live revision moved)
```

- One sentence of context, then the structure. Not three paragraphs building to it.

## Issues, commits and PRs

Same rules as for people, in `docs/development/`:

| Doing | Follow |
|---|---|
| filing an issue | `issues.md`: search first, one problem, `<area>: <symptom>` title, a template, `kind/*` + `area/*` labels |
| committing | Conventional Commits, scopes from `development-workflow.md` |
| opening a PR | `.github/PULL_REQUEST_TEMPLATE.md` filled in, `Fixes #N`, release-note block (`None` if invisible) |
| a new API, CRD field or config key | a design proposal first (`design-proposals.md`) |

## Exceptions

- `../charts/*/values.yaml` keeps its heavy prose commentary — existing convention in that repo, do not strip it.
- `helm/swiss/values.yaml` follows the same convention: values files are read by people choosing values.
