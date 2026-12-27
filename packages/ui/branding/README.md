# Senly Design Tokens

The visual foundation of the Senly interface ecosystem.

Senly Design Tokens defines the shared colors, typography, spacing,
radii, borders, shadows, and interaction states used across Senly's
interface primitives, billing components, and developer tooling.

The design system is built around a cool neutral palette, restrained
visual hierarchy, compact controls, subtle elevation, and consistent
interaction behavior, anchored by Senly's signature orange (`#ff5800`).

## Design Principles

- **Consistency** — Shared visual rules across components, frameworks,
  and application surfaces.
- **Clarity** — Establish hierarchy through typography, contrast,
  spacing, and composition rather than decoration.
- **Restraint** — Use subtle borders, purposeful elevation, and a
  limited palette of radii.
- **Accessibility** — Maintain readable text contrast, identifiable
  controls, and visible keyboard focus states.
- **Density** — Present information efficiently without compromising
  readability or interaction.
- **Predictability** — Apply consistent interaction states across
  independently developed components.
- **Theme awareness** — Support light and dark appearances through
  semantic design tokens.
- **Framework independence** — Maintain a shared visual language
  across React, Vue, and Svelte.

## Visual Identity

| Property             | Value                               |
| -------------------- | ----------------------------------- |
| Brand                | `#ff5800`                           |
| Typeface             | Inter Variable                      |
| Palette              | Cool neutrals with semantic accents |
| Control density      | 32px                                |
| Reference typography | 14px                                |
| Borders              | Alpha-based hairline edges          |
| Radii                | Restrained, role-based rounding     |
| Motion               | Controlled cubic-bezier transitions |
| Appearance           | Light and dark                      |

Typography follows the reference product's visual direction,
with Inter Variable serving as the substitute for its licensed
typeface. Control density and interaction conventions draw
inspiration from Linear.

## Architecture

Design tokens separate visual decisions from component
implementations.

```mermaid
graph TD
    A[Senly Design Standard] --> B[Semantic Design Tokens]

    B --> C[CSS Custom Properties]
    B --> D[shadcn Theme]

    C --> E[Senly UI]
    C --> F[Billing Components]

    E --> G[React]
    E --> H[Vue]
    E --> I[Svelte]

    F --> G
    F --> H
    F --> I

    B --> J[UI Playground]
```

Components consume shared semantic tokens instead of maintaining
independent color palettes, typography scales, or interaction rules.

This allows visual consistency to be maintained independently
of the framework responsible for rendering a component.

## Source Files

| File                                                   | Responsibility                                       |
| ------------------------------------------------------ | ---------------------------------------------------- |
| [`../src/styles/tokens.css`](../src/styles/tokens.css) | Shared CSS design tokens.                            |
| [`../.shadcn/theme.css`](../.shadcn/theme.css)         | Corresponding shadcn theme definitions.              |
| [`senly-branding.json`](senly-branding.json)           | Reference branding profile captured from a live DOM. |

The branding profile is reference material used by the
playground's swatch panel. It is not a runtime dependency
of the component system.

The full visual standard is defined in:

`docs/superpowers/specs/2026-09-07-ui-visual-standard-design.md`

## Design Tokens

### Brand

Brand identity and interactive fills are represented by
separate tokens.

| Token                         | Light     | Purpose                                                |
| ----------------------------- | --------- | ------------------------------------------------------ |
| `--senly-color-brand`         | `#ff5800` | Brand accents, links, focus rings, badges, and charts. |
| `--senly-color-primary`       | `#d14800` | Primary interactive fill with white foreground text.   |
| `--senly-color-primary-hover` | `#bc4100` | Hovered primary interactive fill.                      |

The brand hue is not applied indiscriminately to every
interactive surface.

Primary fills use a darker variation to maintain readable
contrast against white foreground text.

### Neutral Palette

| Token                            | Light     | Purpose                                    |
| -------------------------------- | --------- | ------------------------------------------ |
| `--senly-color-foreground`       | `#131316` | Primary text and foreground content.       |
| `--senly-color-muted-foreground` | `#5f5f6f` | Secondary text and supporting information. |
| `--senly-color-background`       | `#f7f7f8` | Application canvas.                        |
| `--senly-color-card`             | `#ffffff` | Cards and content surfaces.                |
| `--senly-color-muted`            | `#f0f0f2` | Quiet surfaces and hover states.           |
| `--senly-color-raised`           | `#e6e6ea` | Selected and pressed surfaces.             |

Neutral colors establish visual hierarchy without competing
with meaningful semantic accents.

### Borders

| Token                         | Light                 | Purpose                                        |
| ----------------------------- | --------------------- | ---------------------------------------------- |
| `--senly-color-border`        | `rgb(19 19 22 / 8%)`  | Static surface boundaries.                     |
| `--senly-color-input`         | `rgb(19 19 22 / 12%)` | Subtle interactive control boundaries.         |
| `--senly-color-border-strong` | `#82828a`             | Controls requiring a distinguishable boundary. |

Strong borders are used for text fields, selects, number
fields, date pickers, OTP inputs, checkboxes, radio buttons,
switches, slider thumbs, and active tabs.

Alpha-based borders adapt visually to their underlying
surfaces without requiring a separate border color for
every background.

### Semantic Colors

| Token                                    | Purpose                                          |
| ---------------------------------------- | ------------------------------------------------ |
| `--senly-color-destructive`              | Destructive actions, errors, and invalid states. |
| `--senly-color-{tone}-subtle`            | Tinted semantic backgrounds.                     |
| `--senly-color-{tone}-subtle-foreground` | Foreground text for tinted semantic surfaces.    |

The light destructive color is `#d02334`.

Semantic colors communicate meaning and state. They should
not be used solely as decorative accents.

### Typography

Senly uses Inter Variable with a restrained typography scale.

| Token               | Size   | Purpose                                         |
| ------------------- | ------ | ----------------------------------------------- |
| `--senly-text-sm`   | `12px` | Supporting information, labels, and metadata.   |
| `--senly-text-base` | `13px` | Standard interface text.                        |
| `--senly-text-lg`   | `16px` | Prominent interface text and section hierarchy. |

Typography should establish hierarchy through size, weight,
contrast, and spacing rather than excessive variation.

### Radii

| Token                    | Value  | Purpose                                    |
| ------------------------ | ------ | ------------------------------------------ |
| `--senly-radius-control` | `6px`  | Buttons, inputs, and interactive controls. |
| `--senly-radius-large`   | `8px`  | Cards and popovers.                        |
| `--senly-radius-surface` | `12px` | Dialogs and prominent surfaces.            |

Radius values correspond to the role of an element rather
than arbitrary aesthetic preferences.

### Elevation

| Token                     | Purpose                                   |
| ------------------------- | ----------------------------------------- |
| `--senly-shadow-raised`   | Subtle elevation for filled surfaces.     |
| `--senly-shadow-floating` | Popovers, menus, and floating interfaces. |
| `--senly-shadow-modal`    | Dialogs and modal surfaces.               |

Elevation communicates surface separation and layering.

Avoid combining redundant borders and shadows to create
unnecessarily heavy visual boundaries.

### Motion

```css
--senly-ease-control: cubic-bezier(0.33, 1, 0.68, 1);
```

Motion should communicate interaction, continuity, and
changes in interface state.

Transitions remain restrained and purposeful rather than
decorative or distracting.

Components should respect reduced-motion preferences.

## Interaction States

Every interactive component follows a consistent visual
state model.

| State    | Visual treatment                                                             |
| -------- | ---------------------------------------------------------------------------- |
| Rest     | A single border or elevation treatment.                                      |
| Hover    | Background advances one step along the neutral ramp.                         |
| Focus    | A soft 3px focus halo using the ring color at 24% opacity.                   |
| Pressed  | Raised background treatment.                                                 |
| Selected | Raised background with medium font weight (`500`).                           |
| Disabled | Reduced opacity (`0.5`) without changing the underlying fill.                |
| Invalid  | Destructive border and, for text fields, an additional 1px destructive ring. |

### Rest

An element should have one primary edge treatment:

- Control border.
- Static surface border.
- Floating shadow.
- Modal shadow.

Avoid combining multiple treatments unless required to
communicate an explicit interaction state.

### Hover

Hover states use a subtle background transition.

Border colors remain stable to prevent visual noise and
unnecessary changes in component emphasis.

### Focus

Keyboard focus is represented by a soft, visible halo
around interactive controls, including buttons.

The standard focus treatment uses a 3px shadow with the
ring color at 24% opacity.

Focus indicators must remain distinguishable against
adjacent surfaces in both light and dark appearances.

### Disabled

Disabled controls retain their existing visual structure
with reduced opacity.

Disabled behavior must also be enforced through the
component's interaction semantics. Opacity alone does
not disable an element.

### Selected

Selected controls use the raised neutral surface and
a font weight of `500`.

Selection remains visually distinguishable from hover
and resting states.

### Invalid

Invalid text fields use a destructive border and an
additional 1px destructive ring.

This changes both the hue and visual weight of the
control boundary, reducing reliance on color alone.

Validation messages should provide additional context
when appropriate.

## Accessibility

Accessibility is part of the visual system rather
than a separate styling layer.

The design standard includes:

- Readable foreground and background combinations.
- Distinguishable interactive control boundaries.
- Consistent keyboard focus indicators.
- Semantic error and disabled states.
- Visual cues beyond color alone.
- Light and dark appearance support.
- Reduced-motion considerations.

Accessibility must also be maintained at the component
implementation level through semantic elements,
accessible names, keyboard interactions, and appropriate
state attributes.

Design tokens alone do not guarantee accessibility compliance.

## Using Design Tokens

Components should reference semantic CSS custom properties
rather than hardcoding visual values.

```css
.billing-card {
	color: var(--senly-color-foreground);
	background: var(--senly-color-card);
	border: 1px solid var(--senly-color-border);
	border-radius: var(--senly-radius-large);
	font-size: var(--senly-text-base);
}
```

An interactive control can use the corresponding primary
and interaction tokens.

```css
.billing-action {
	color: white;
	background: var(--senly-color-primary);
	border-radius: var(--senly-radius-control);
	transition: background 150ms var(--senly-ease-control);
}

.billing-action:hover {
	background: var(--senly-color-primary-hover);
}

.billing-action:disabled {
	opacity: 0.5;
}
```

Semantic token usage allows components to retain their
intended visual role as the design system evolves.

## Preview

The Senly UI Playground provides an interactive environment
for reviewing design tokens and component behavior.

Located at:

[`apps/ui-playground`](../../../apps/ui-playground)

Components render in light and dark appearances side by
side through an A/B split.

Portaled surfaces follow the appearance of the pane from
which they are opened, allowing overlays and floating
interfaces to be evaluated within their intended theme.

The playground can be used to inspect:

- Color palettes and semantic tones.
- Typography and visual hierarchy.
- Component density and alignment.
- Borders, radii, shadows, and elevation.
- Hover, focus, selected, disabled, and invalid states.
- Light and dark appearance consistency.
- Portaled surfaces and floating interfaces.

## Maintaining the Design System

When introducing or modifying a component:

1. Use existing semantic tokens wherever possible.
2. Follow the established typography and control density.
3. Apply the appropriate border, radius, and elevation treatment.
4. Implement the complete set of applicable interaction states.
5. Preserve keyboard accessibility and semantic behavior.
6. Review the component in light and dark appearances.
7. Verify that portaled surfaces inherit the intended appearance.
8. Keep shared token definitions and their theme mirrors synchronized.

Changes to the visual system should be deliberate and
consistent across the entire component ecosystem.

Individual components should not introduce competing
visual conventions when an existing design-system
primitive can express the same intent.

## Related Packages

| Package      | Responsibility                                              |
| ------------ | ----------------------------------------------------------- |
| Senly UI     | Shared accessible interface primitives.                     |
| Billing Core | Framework-independent billing behavior and presentation.    |
| React        | React billing components.                                   |
| Vue          | Vue billing components.                                     |
| Svelte       | Svelte billing components.                                  |
| Studio       | Interactive development and billing inspection environment. |

## License

MIT © 2026 Selemon Brahanu.
