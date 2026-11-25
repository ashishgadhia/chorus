# The brand kit

The Per Scholas brand (2026) as the native shell and the document pages use it. The written rules the kit was derived from live in the training repository, `docs/pending/brand-themes.md` (the guide's pages are cited there); this folder holds what the code needs.

**Precedence (Ashish, 18 November 2026).** JT's instance is the reference for what is on a screen and where: the flows, the fields, the layout as he built it. The brand kit decides how it looks: typeface, color, theme, spacing, the wordmark and the Arc. Where his instance departs from the brand in any of those, the brand wins, and nobody copies a color or a font out of the prototype.

| File | What |
|---|---|
| `brand.css` | the tokens (palette, roles per theme, the focus ring), the fonts, and the shared components (pills, tables, cards) for the document pages |
| `fonts/` | Parabolica Regular, Medium, Bold and Mandrel Condensed Medium, self-hosted |
| `wordmark-luminous.svg` | the horizontal primary wordmark in Luminous; at least 310 px wide on screen |
| `wordmark-stacked-luminous.svg` | the stacked alternate in Luminous; at least 208 px wide; the sidebar's mark |
| `arc-rays-sky.svg` | the Arc, the brand's device, in Sky; a watermark at about a quarter opacity, used sparingly, never stretched |
| `favicon.svg`, `favicon.png` | the tab icon, the Arc in Luminous on a Slate tile, shared with Per Scholas Learn |

**The rules that bind a UI**, from the guide: the palette is Slate, Cloud, White, Sky, Luminous, UV and Plum, never tinted; surfaces layer White over Cloud (light) or White at six percent over Slate (dark); the primary action is Sky with Slate type; the signal (active navigation, badges, key numbers) is Luminous with Slate type; links are Plum on Cloud and White, Sky on Slate; the focus ring is UV on light and Luminous on dark; Parabolica for headlines and body, Mandrel Condensed for kickers; status colors (open, done, warning) stay functional outside the palette. The approved pairings and the traps (UV and Plum text on Slate fail; Sky, Luminous, White and Cloud fail as text on Cloud and White) are in the written rules.

The shell (`apps/shell`) loads `brand.css` first and adds the application layout in `src/styles/shell.css`; a tenant's own colors arrive as `--tenant-*` tokens from its branding record and show where the product's identity does (the sidebar, the sign-in band, the active marker). The Per Scholas record carries the kit's values; a white-label tenant carries its own.
