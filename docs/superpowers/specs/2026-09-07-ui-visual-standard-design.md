# @senly/ui visual standard

Status: approved in conversation (font, brand fill, neutrals, density chosen by the owner).

## Problem

Components were individually correct but visually inconsistent: no webfont shipped,
warm greys against white surfaces, black text on the brand fill, four different edge
treatments, six type sizes, filled disabled states. The reference is Clerk's typeface
direction (Inter Variable as the free stand-in for Suisse Int'l) and Linear's
control standard, at Clerk's product density.

## Decisions

| Area       | Decision                                                                                                                                                                                                          |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typeface   | `Inter Variable` via `@fontsource-variable/inter`, imported by `tokens.css`; `font-feature-settings: "cv01","ss03","cv11"`; tracking `0` at body sizes, `-0.01em` (lg) — matches measured Clerk sign-up component |
| Type scale | `sm` 12/16 · `base` 13/18 · `lg` 16/24. Weights 400 body · 500 labels/controls · 600 titles                                                                                                                       |
| Neutrals   | Clerk's cool ramp: `#f7f7f8` canvas · `#ffffff` surface · `#f0f0f2` muted · `#e6e6ea` raised · `#5f5f6f` secondary · `#131316` ink. Dark: `#131316` · `#1b1b1f` · `#212126` · `#2b2b34` · `#a3a3ad` · `#f6f6f7`   |
| Edges      | Alpha borders (`rgb(ink / 8%)` border, `/ 12%` input) so edges sit on any surface                                                                                                                                 |
| Brand      | `primary` `#e04e00` fill with white text (AA 4.5:1); `brand` `#ff5800` accent for links, focus ring, badges, charts                                                                                               |
| Density    | Controls 32px default (`sm` 28, `lg` 36), menu items 28px, table rows 40px, icon slot 16px                                                                                                                        |
| Radius     | 6px controls · 8px cards/popovers · 12px dialogs/sheets                                                                                                                                                           |

## Rules every component follows

1. **Edge**: exactly one of — rest control / static surface: `1px solid` border token, no shadow;
   primary or destructive fill: `--senly-shadow-raised`; floating surface: border via
   `--senly-shadow-floating`; modal: `--senly-shadow-modal`.
2. **Hover**: background one step up the ramp (`card → muted → raised`); border unchanged.
3. **Focus-visible**: `0 0 0 3px color-mix(in srgb, ring 24%, transparent)` halo, everywhere.
4. **Disabled**: `opacity: 0.5`, `cursor: default`; never a fill change.
5. **Selected / active**: `raised` background, weight 500.
6. **Invalid**: destructive border + destructive halo.
7. **Type**: only `--senly-text-*` sizes; `font-family` from the token; features and tracking inherited from the root class set by tokens.

## Files

- `packages/ui/src/styles/tokens.css` (rewritten, same token names + `--senly-color-brand`,
  `--senly-color-raised`, `--senly-text-*`, `--senly-leading-*`, `--senly-tracking*`,
  `--senly-font-features`, `--senly-shadow-floating`, `--senly-shadow-modal`,
  `--senly-color-backdrop`, `--senly-radius-surface`).
- `packages/ui/scripts/build.ts` keeps the font `@import` external.
- All 46 `packages/ui/src/components/*.css` restyled by the rules above; `.tsx` untouched
  except where a class is needed for a rule.
- `packages/ui/.shadcn/theme.css`, `packages/ui/branding/README.md`, playground chrome synced.

## Verification

Lint, build, tests; every section screenshotted in the A/B playground in both modes.
