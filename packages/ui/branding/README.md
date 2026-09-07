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

Preview them in `apps/ui-playground`.
