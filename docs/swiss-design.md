# Design decisions for Swiss pages in Console

Console’s built-in inference pages present Swiss resources through `@modelsphere/ui`. The shared package tracks a pinned Rise design revision. The [lockfile](../web/packages/ui/rise.lock.json) records the source and adaptations, and the [page guidelines](development/ui-page-guidelines.md) describe how to use the components.

## Theme colors and surfaces

Rise brought its primary-color calculation into the design package in September 2026 so the algorithm and semantic tokens could evolve together. When Rise moved from HSL to OKLCH, it kept the existing foreground selection rule. Console inherits both decisions.

- **Accent.** A built-in swatch and a custom hex color go through the same conversion. Nearly neutral colors receive zero chroma and hue to prevent rounding noise from introducing a tint. The Console shell owns the list of named themes.
- **Foreground.** The luminance of the chosen accent determines whether its text is light or dark. The algorithm uses linear sRGB for the contrast calculation and switches to the dark foreground when contrast with white falls below 3.5. This design threshold preserves light text on the standard blue accent.
- **Surfaces.** A palette changes related surfaces and borders together so the page, card, and sidebar remain distinguishable. In the minimal gradient layout, one continuous canvas sits behind a transparent sidebar. A separate sidebar tint would leave a visible seam beside the content panel.

## Resource names and values

`ResourceNameCell` arranges the name, optional identifier, and badges. The page supplies navigation and business labels. `ValueText` handles truncation, copying, and masking for both rows.

- Clickable values use the theme accent and a 6% foreground tint on hover. The text color can be overridden for a secondary identifier. This keeps dense tables readable, but a neutral accent can make links hard to distinguish from adjacent text. A navigation icon can supply a second cue on detail pages.
- CSS handles trailing ellipses. Middle truncation preserves both ends of a URL or identifier, and leading truncation preserves the filename at the end of a path. Both use a character limit and retain a CSS ellipsis for narrow containers.
- A truncated value can expose its full text through a tooltip. A masked value omits the tooltip until the user reveals it.

## Segmented choices

`SegmentedControl` uses radio inputs for a single submitted value. This gives form submission and arrow-key navigation the same behavior as a radio group. Tabs switch between views, and toggle groups support filters that allow an empty selection.

- The track fits its options. Both width and maximum width use `fit-content` so a parent field’s full-width rule cannot stretch the track.
- Checked items set their hover foreground explicitly. An ordinary hover selector can otherwise win over the checked selector and obscure text against a solid accent.
- The sliding indicator follows the measured bounds of the selected option when labels wrap or density changes. A hint shares the radio’s keyboard focus target, keeping each option a single stop.
