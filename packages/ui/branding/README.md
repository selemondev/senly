# Senly design tokens

The Senly design system: hairline borders, softly layered shadows, restrained
radii, and calm cubic-bezier transitions — anchored on the Senly brand token
**`#ff5800`**.

## What lives here

- **`senly-branding.json`** — the Senly branding profile: colors, typography,
  spacing, and component snapshots taken from a live DOM. This is the reference
  we build the design system upon.

## Senly design tokens (see `../.shadcn/theme.css`)

| Token            | Value       | Notes                                       |
| ---------------- | ----------- | ------------------------------------------- |
| `--brand` / `--primary` | `#ff5800` | brand anchor                          |
| `--primary-hover`       | `#e34e00` | hovered brand fill                    |
| `--primary-border`      | `#c64200` | brand border (fill edge)              |
| `--ring`                | `#ff5800` | focus ring (brand hue, soft halo)     |
| `--border` / `--input`  | `#e8e6e4` / `#dcd9d6` | hairline neutrals         |
| `--foreground`          | `#141312` | near-black ink                        |
| `--background`          | `#f7f7f7` | app canvas                            |
| `--secondary`           | `#efeeed` | quiet surface                         |
| `--destructive`         | `#cc272e` | error / danger                        |
| radius (control)        | `0.375rem`| restrained default                    |
| `--shadow-hairline` / `--shadow-card` / `--shadow-raised` | — | layered elevation |
| `--ease-control`        | `cubic-bezier(0.33, 1, 0.68, 1)` | calm easing        |

## State recipes (verified against the reference product UI, light + dark)

- **Rest edge**: 1px hairline ring (~7–11% ink) - `--border` / `--input` /
  `--shadow-hairline`. Dark mode flips the ink to white at the same opacity.
- **Focus**: the edge strengthens and a soft 3px halo appears at low opacity -
  `0 0 0 3px color-mix(ring 24%)`. The reference uses a neutral-ink halo; Senly
  intentionally tints it with the brand hue (`--ring: #ff5800`). Every control,
  including buttons, uses the same halo - never a hard outline.
- **Raised (primary) surfaces**: brand fill + `inset 0 1px white/10%` +
  `0 1px 3px ink/20%` (`--shadow-raised`).
- **Controls**: ~2rem tall, 6px radius, weight 500 labels, 400 inputs.

Preview them in `apps/ui-playground` - every component renders light and dark
side by side (A/B split), and portaled surfaces follow the pane you interact with.
