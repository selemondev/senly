<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly UI</h1>

<p align="center">
  Accessible, composable interface primitives for React, Vue, and Svelte.
</p>

<p align="center">
  <a href="https://senly.dev/docs/senly-ui">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/ui">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly UI is an open-source, multi-framework component library
and design system for building consistent, accessible interfaces.

It provides reusable interface primitives, semantic design tokens,
shared styles, and framework-native components for React, Vue,
and Svelte.

Each framework implementation follows the same visual standard
while using its own underlying interaction and accessibility
primitives.

Although Senly UI provides the visual foundation for Senly's
billing components and developer tooling, it can be used
independently to build interfaces outside the billing ecosystem.

## Why Senly UI?

A consistent interface requires more than a collection of components.

Typography, spacing, colors, borders, motion, accessibility,
and interaction states should follow a coherent visual language
regardless of the framework used to render them.

Senly UI separates these visual decisions from framework-specific
implementations, allowing applications to maintain a consistent
design system across different frontend environments.

## Features

- **Multi-framework** — Native implementations for React,
  Vue, and Svelte.
- **Composable primitives** — Build complex interfaces from
  reusable, focused components.
- **Accessibility** — Built on established accessible
  interaction primitives.
- **[Semantic design tokens](https://senly.dev/docs/senly-ui/tokens)** —
  Shared colors, typography, radii, borders, shadows, and motion.
- **[Light and dark themes](https://senly.dev/docs/senly-ui/theming)** —
  Theme-aware components with consistent visual behavior.
- **Shared visual standard** — Consistent interaction states,
  control density, typography, and elevation across frameworks.
- **Customizable** — Adapt the visual system through CSS custom
  properties and component composition.
- **CSS-first styling** — Use shared component styles without
  requiring framework-specific JavaScript.
- **Granular imports** — Import individual components through
  dedicated package entry points.
- **Independent usage** — Build interfaces without requiring
  Senly Core, a billing instance, or payment infrastructure.

## Frameworks

Senly UI uses framework-native interaction primitives rather
than introducing a single rendering abstraction across frameworks.

| Framework | Supported version                  | Foundation                           |
| --------- | ---------------------------------- | ------------------------------------ |
| React     | 18.2+                              | [Base UI](https://base-ui.com)       |
| Vue       | 3.5+                               | [Reka UI](https://reka-ui.com)       |
| Svelte    | 5.57+                              | [Bits UI](https://bits-ui.com)       |
| CSS       | Build tool with CSS import support | Shared stylesheets and design tokens |

Each implementation preserves the conventions of its respective
framework while sharing the same visual foundation.

## Architecture

```mermaid
graph TD
    A[Senly Visual Standard] --> B[Semantic Design Tokens]
    B --> C[Shared Component Styles]

    C --> D[React Components]
    C --> E[Vue Components]
    C --> F[Svelte Components]

    G[Base UI] --> D
    H[Reka UI] --> E
    I[Bits UI] --> F

    D --> J[Applications]
    E --> J
    F --> J

    D --> K[Billing Interfaces]
    E --> K
    F --> K

    C --> L[CSS-only Interfaces]
```

The design system establishes the visual contracts shared
by all implementations.

Framework-specific primitives provide interaction behavior,
while shared tokens and styles maintain visual consistency.

## Components

Senly UI provides reusable primitives for constructing
application interfaces.

| Category              | Components and responsibilities                                          |
| --------------------- | ------------------------------------------------------------------------ |
| Actions               | Buttons, toggles, and interactive controls.                              |
| Forms                 | Inputs, selects, checkboxes, radio buttons, switches, and number fields. |
| Date and time         | Calendars and date pickers.                                              |
| Overlays              | Dialogs, popovers, menus, and floating surfaces.                         |
| Navigation            | Tabs, sidebar controls, and navigational elements.                       |
| Feedback              | Loading states, validation states, and semantic indicators.              |
| Data presentation     | Cards, badges, sliders, and content surfaces.                            |
| Authentication inputs | One-time password input controls.                                        |
| Layout                | Shared interface structure, spacing, and surface treatments.             |

Explore the [component documentation](https://senly.dev/docs/senly-ui)
for the complete component reference, available properties,
and implementation examples.

## Design System

Senly UI follows a shared visual standard built around
clarity, restraint, accessibility, and information density.

| Property                | Design standard                                          |
| ----------------------- | -------------------------------------------------------- |
| Brand color             | `#ff5800`                                                |
| Typeface                | Inter Variable                                           |
| Color palette           | Cool neutrals with semantic accents                      |
| Control density         | 32px reference controls                                  |
| Typography              | 12px, 13px, and 16px                                     |
| Control radius          | 6px                                                      |
| Card and popover radius | 8px                                                      |
| Dialog radius           | 12px                                                     |
| Borders                 | Subtle alpha-based edges and stronger control boundaries |
| Motion                  | Restrained cubic-bezier transitions                      |
| Appearance              | Light and dark                                           |

Brand identity, interactive fills, semantic colors,
and surface treatments are represented by distinct tokens.

Components consume these semantic definitions rather than
maintaining independent visual conventions.

### Design Tokens

Shared CSS custom properties establish the visual foundation
of the component ecosystem.

```css
--senly-color-brand: #ff5800;
--senly-color-primary: #d14800;
--senly-color-primary-hover: #bc4100;

--senly-radius-control: 6px;
--senly-radius-large: 8px;
--senly-radius-surface: 12px;

--senly-ease-control: cubic-bezier(0.33, 1, 0.68, 1);
```

Applications can use the same tokens when constructing
custom interfaces alongside Senly UI components.

See the [design token reference](https://senly.dev/docs/senly-ui/tokens)
for the complete visual system.

### Interaction States

Components follow consistent visual rules across supported
framework implementations.

| State    | Treatment                                             |
| -------- | ----------------------------------------------------- |
| Rest     | A single primary border or elevation treatment.       |
| Hover    | Background advances along the appropriate color ramp. |
| Focus    | A visible, soft 3px focus halo.                       |
| Selected | Raised background and medium font weight.             |
| Disabled | Reduced opacity without changing the underlying fill. |
| Invalid  | Destructive boundary with additional visual emphasis. |

These rules establish predictable behavior across
independently developed interfaces.

## Getting Started

### Requirements

Use a supported frontend framework and a build tool
that supports CSS imports.

### Installation

Install Senly UI alongside the interaction primitives
required by your framework.

#### React

```sh
npm install @senlys/ui @base-ui/react
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add @senlys/ui @base-ui/react

# Yarn
yarn add @senlys/ui @base-ui/react

# Bun
bun add @senlys/ui @base-ui/react
```

</details>

#### Vue

```sh
npm install @senlys/ui reka-ui
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add @senlys/ui reka-ui

# Yarn
yarn add @senlys/ui reka-ui

# Bun
bun add @senlys/ui reka-ui
```

</details>

#### Svelte

```sh
npm install @senlys/ui bits-ui
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add @senlys/ui bits-ui

# Yarn
yarn add @senlys/ui bits-ui

# Bun
bun add @senlys/ui bits-ui
```

</details>

### Basic Usage

Import the shared design tokens and the component required
by your application.

`src/save-button.tsx`

```tsx
import "@senlys/ui/tokens.css";
import { Button } from "@senlys/ui/react/button";

export function SaveButton() {
	return <Button type="submit">Save changes</Button>;
}
```

Components can be composed into existing application interfaces
without introducing a separate application shell or requiring
Senly's billing engine.

See the [installation guide](https://senly.dev/docs/senly-ui/installation)
for framework-specific setup and stylesheet configuration.

## Custom Interfaces

Senly UI provides the visual and interaction foundations
for building application-specific interfaces.

Applications can combine provided components with custom
elements that consume the same semantic design tokens.

```css
.account-panel {
	color: var(--senly-color-foreground);
	background: var(--senly-color-card);
	border: 1px solid var(--senly-color-border);
	border-radius: var(--senly-radius-large);
	font-size: var(--senly-text-base);
}
```

Custom interfaces can participate in the shared visual system
without depending on a particular component implementation.

Developers retain control over application layout, branding,
routing, state management, and business logic.

## Theming

Senly UI supports light and dark appearances through
semantic CSS custom properties.

Themes define the visual representation of components
without changing their underlying interaction behavior.

Applications can customize supported tokens to adapt:

- Brand and semantic colors.
- Foreground and background colors.
- Typography.
- Control dimensions.
- Borders and radii.
- Shadows and elevation.
- Interaction transitions.

See the [theming documentation](https://senly.dev/docs/senly-ui/theming)
for configuration and theme customization.

## Accessibility

Accessibility is a foundational concern of the component system.

Senly UI builds on framework-native accessible interaction
primitives while maintaining a shared visual standard.

The design system addresses:

- Keyboard interaction and navigation.
- Visible focus indicators.
- Accessible component states.
- Semantic form controls.
- Distinguishable interactive boundaries.
- Readable foreground and background combinations.
- Validation and error presentation.
- Consistent overlay behavior.

Applications remain responsible for providing meaningful
labels, appropriate component composition, and accessible
application-specific workflows.

The component library does not independently guarantee
accessibility compliance for an entire application.

## UI Playground

The Senly UI Playground provides an interactive environment
for developing and inspecting the component ecosystem.

Located in [`apps/ui-playground`](../../apps/ui-playground),
the playground renders components in light and dark
appearances side by side.

Portaled interfaces follow the appearance of the pane
from which they are opened.

The playground provides a dedicated environment for reviewing
component appearance, interaction states, theme consistency,
visual regressions, and framework-specific implementations.

## Use Cases

Senly UI can serve as the interface foundation for:

- Application design systems.
- Administrative dashboards.
- Developer tooling.
- Commerce and billing platforms.
- Customer-facing portals.
- Data-intensive applications.
- Multi-framework component ecosystems.
- Applications requiring consistent light and dark appearances.

Its applicability is not limited to financial or billing interfaces.

## Design Principles

### Shared Visual Language

Components across React, Vue, and Svelte follow the same
design tokens and visual conventions.

### Native Framework Integration

Each implementation follows its framework's rendering
and interaction model rather than introducing an artificial
cross-framework runtime.

### Composability

Focused interface primitives can be combined into complex,
application-specific experiences.

### Accessibility

Visual presentation and interaction semantics should work
together to produce usable interfaces.

### Semantic Styling

Components express their visual roles through shared tokens
rather than hardcoded, component-specific design decisions.

### Separation of Concerns

Interface primitives remain independent of billing execution,
financial operations, persistence, and application business logic.

## Related Packages

| Package                         | Description                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------ |
| [Billing Core](../billing-core) | Framework-independent billing behavior, state management, and formatting.      |
| [React](../react)               | Composable billing interfaces for React applications.                          |
| [Vue](../vue)                   | Composable billing interfaces for Vue applications.                            |
| [Svelte](../svelte)             | Composable billing interfaces for Svelte applications.                         |
| [Nuxt](../nuxt)                 | Native billing infrastructure for Nuxt applications.                           |
| [Studio](../studio)             | Interactive development and inspection environment for billing infrastructure. |

## Documentation

- [Senly UI](https://senly.dev/docs/senly-ui)
- [Installation](https://senly.dev/docs/senly-ui/installation)
- [Design Tokens](https://senly.dev/docs/senly-ui/tokens)
- [Theming](https://senly.dev/docs/senly-ui/theming)
- [Billing Components](https://senly.dev/docs/ui)

## Contributing

Senly UI is free and open-source software.

Contributions to interface primitives, accessibility,
framework implementations, design tokens, visual consistency,
testing, and documentation are welcome.

Follow the [contributing guide](../../CONTRIBUTING.md)
to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
