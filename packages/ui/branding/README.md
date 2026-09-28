# Senly design tokens

The Senly design system: Inter Variable, a cool neutral ramp, alpha hairline
edges, restrained radii, and calm cubic-bezier transitions - anchored on the
Senly brand hue **`#ff5800`**. Typeface direction follows the reference product
UI (Inter Variable stands in for its licensed face); control rules follow
Linear's standard at the reference's 32px / 14px density.

The full standard, with the rules every component follows, lives in
`docs/superpowers/specs/2026-09-07-ui-visual-standard-design.md`.

## What lives here

- **`senly-branding.json`** - the branding profile captured from a live DOM.
  Reference only; nothing consumes it except the playground swatch panel.

## Tokens (`../src/styles/tokens.css`, mirrored in `../.shadcn/theme.css`)

| Token                                      | Light                            | Notes                                                                                                                    |
| ------------------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `--senly-color-brand`                      | `#ff5800`                        | accent hue: links, ring, badges, charts                                                                                  |
| `--senly-color-primary`                    | `#d14800`                        | brand **fill**; white text 4.5:1 (AA)                                                                                    |
| `--senly-color-primary-hover`              | `#bc4100`                        | hovered fill; white text 5.4:1                                                                                           |
| `--senly-color-foreground`                 | `#131316`                        | ink                                                                                                                      |
| `--senly-color-muted-foreground`           | `#5f5f6f`                        | secondary text                                                                                                           |
| `--senly-color-background`                 | `#f7f7f8`                        | app canvas                                                                                                               |
| `--senly-color-card`                       | `#ffffff`                        | surface                                                                                                                  |
| `--senly-color-muted`                      | `#f0f0f2`                        | quiet surface / hover                                                                                                    |
| `--senly-color-raised`                     | `#e6e6ea`                        | selected / pressed                                                                                                       |
| `--senly-color-border`                     | `rgb(19 19 22 / 8%)`             | static edges (alpha: works on any surface)                                                                               |
| `--senly-color-input`                      | `rgb(19 19 22 / 12%)`            | edges of outline buttons, toggle, calendar, carousel and sidebar trigger                                                 |
| `--senly-color-border-strong`              | `#82828a`                        | ≥3:1 edge: text fields, selects, number field, date picker, OTP slots, checkbox, radio, switch, slider thumb, active tab |
| `--senly-color-destructive`                | `#d02334`                        | error / danger fill (white text)                                                                                         |
| `--senly-color-{tone}-subtle(-foreground)` | -                                | tinted badge surface / tone text on any surface                                                                          |
| `--senly-text-sm/base/lg`                  | `12 / 13 / 16px`                 | the whole type scale                                                                                                     |
| `--senly-radius-control/large/surface`     | `6 / 8 / 12px`                   | controls / cards+popovers / dialogs                                                                                      |
| `--senly-shadow-raised/floating/modal`     | -                                | fills / popups / dialogs                                                                                                 |
| `--senly-ease-control`                     | `cubic-bezier(0.33, 1, 0.68, 1)` | calm easing                                                                                                              |

## State recipes

- **Rest**: one edge per element - control border, static border, floating
  shadow, or modal shadow. Never two.
- **Hover**: background one step up the ramp; the border never changes.
- **Focus**: `0 0 0 3px color-mix(ring 24%)` halo on every control, including
  buttons. Never a hard outline.
- **Disabled**: `opacity: 0.5`; never a fill change.
- **Selected**: `raised` background, weight 500.
- **Invalid**: `destructive` border plus a 1px `destructive` ring on text
  fields, so the edge doubles in weight as well as changing hue.

Preview them in `apps/ui-playground` - every component renders light and dark
side by side (A/B split), and portaled surfaces follow the pane you interact with.
