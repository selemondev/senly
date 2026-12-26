<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Vue</h1>

<p align="center">
  Composable billing interfaces for Vue and Nuxt applications.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ui/vue">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/vue">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Vue provides the components and shared billing behavior
needed to build customer-facing billing experiences in Vue
and Nuxt.

Built on Senly Billing Core and Senly UI, it brings pricing,
checkout, subscription management, usage visualization, and
payment interactions into a composable component ecosystem.

Developers can integrate complete billing interfaces into their
applications or compose individual components to build experiences
around their own products, business models, and design requirements.

## Features

- **Native Vue integration** — Billing components designed
  for Vue 3 and Nuxt applications.
- **[Pricing tables](https://senly.dev/docs/ui/pricing-table)** —
  Present products, pricing models, feature comparisons,
  and billing intervals.
- **[Checkout](https://senly.dev/docs/ui/checkout)** —
  Build customer-facing payment experiences with payment
  selection, currency presentation, and transaction status updates.
- **[Customer portal](https://senly.dev/docs/ui/customer-portal)** —
  Provide interfaces for subscription management, invoices,
  saved payment methods, and customer billing information.
- **[Usage visualization](https://senly.dev/docs/metering)** —
  Present metered consumption, usage history, and resource allowances.
- **Prepaid credits** — Display available credit balances
  and consumption.
- **[Usage alerts](https://senly.dev/docs/usage-limits)** —
  Provide interfaces for configuring consumption thresholds
  and notification preferences.
- **[Wallet integrations](https://senly.dev/docs/ui/wallets)** —
  Support stablecoin payment experiences through connected wallets.
- **Accessibility** — Build on shared accessible interface
  primitives from Senly UI.
- **Customization** — Compose billing interfaces around your
  application's branding and design requirements.
- **Shared billing behavior** — Reuse state management,
  formatting, and interaction logic from Billing Core.

## Architecture

```mermaid
graph TD
    A[Vue or Nuxt Application] --> B[Senly Vue]

    B --> C[Senly UI]
    B --> D[Senly Billing Core]

    C --> E[Interface Primitives]
    D --> F[State Management]
    D --> G[Billing Logic]
    D --> H[Formatting]
    D --> I[Wallet Integrations]

    B --> J[Senly Billing API]
    J --> K[Senly Core]
```

Senly Vue handles framework-specific rendering and integration,
while Billing Core provides shared billing behavior and Senly UI
provides the underlying interface primitives.

Financial operations remain the responsibility of the server-side
billing infrastructure.

## Components

| Component                                                    | Description                                                          |
| ------------------------------------------------------------ | -------------------------------------------------------------------- |
| [Pricing Table](https://senly.dev/docs/ui/pricing-table)     | Product pricing, plan comparisons, and billing intervals.            |
| [Checkout](https://senly.dev/docs/ui/checkout)               | Payment selection, currency presentation, and checkout experiences.  |
| [Customer Portal](https://senly.dev/docs/ui/customer-portal) | Subscription management, invoices, and customer billing information. |
| Usage Meters                                                 | Visualization of resource consumption and usage allowances.          |
| Usage Charts                                                 | Historical consumption across billing periods.                       |
| Credit Balances                                              | Presentation of available prepaid credits.                           |
| [Usage Alerts](https://senly.dev/docs/usage-limits)          | Customer-configurable consumption thresholds and notifications.      |
| [Wallets](https://senly.dev/docs/ui/wallets)                 | Wallet connections and stablecoin payment interactions.              |

Explore the [Vue documentation](https://senly.dev/docs/ui/vue)
for available components, configuration, and usage examples.

## Getting Started

### Installation

Requires Vue 3.5 or later and a build tool that supports
CSS imports.

```sh
npm install @senlys/vue
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add @senlys/vue

# Yarn
yarn add @senlys/vue

# Bun
bun add @senlys/vue
```

</details>

### Basic Usage

Import the shared styles and render a pricing table within
a Vue component.

`src/components/Plans.vue`

```vue
<script setup lang="ts">
import "@senlys/vue/styles.css";
import { PricingTable } from "@senlys/vue";

const plans = [
	{
		id: "pro",
		name: "Pro",
		price: {
			monthly: "USD 20 / month",
		},
		features: ["Team access"],
	},
];
</script>

<template>
	<PricingTable :plans="plans" @select="console.log" />
</template>
```

The pricing table presents the available plans and exposes
selection events to the surrounding application.

Applications can retrieve product and pricing information
from their server-side billing infrastructure and connect
plan selection to their own checkout workflows.

See the [pricing table documentation](https://senly.dev/docs/ui/pricing-table)
for component configuration and integration examples.

## Nuxt Integration

Senly Vue components can be used within Nuxt applications.

For deeper framework integration, [Senly Nuxt](../nuxt)
provides a dedicated module that connects Senly's billing
infrastructure with Nuxt's application architecture.

```mermaid
graph TD
    A[Nuxt Application] --> B[Senly Nuxt]
    A --> C[Senly Vue]

    B --> D[Server-side Billing Infrastructure]
    C --> E[Customer-facing Billing Interfaces]

    D --> F[Senly Core]
    E --> G[Senly Billing Core]
    E --> H[Senly UI]
```

Developers can use Senly Vue independently or alongside
the dedicated Nuxt integration.

See the [Nuxt integration guide](https://senly.dev/docs/frameworks/nuxt)
for framework-specific configuration.

## Building Billing Interfaces

Senly Vue provides reusable billing components for applications,
commerce frameworks, billing platforms, and other products that
require customer-facing financial interfaces.

Components can be embedded within existing application pages
or composed into dedicated billing experiences.

Developers retain control over:

- Application routing and authentication.
- Layout, styling, and branding.
- Product presentation and pricing models.
- Customer-facing billing workflows.
- Server-side billing infrastructure.

Senly Vue provides the interface layer without prescribing
the architecture of the surrounding application.

## Design System

Senly Vue follows the shared Senly visual standard through
Senly UI and Billing Core.

The component ecosystem uses semantic design tokens,
consistent interaction states, shared typography, and
light and dark appearance support.

Applications can adapt their billing interfaces through
supported component configuration and theme customization.

See [Senly UI](https://senly.dev/docs/senly-ui) and the
[theming documentation](https://senly.dev/docs/senly-ui/theming)
for the underlying visual system.

## Security

Billing interfaces operate against server-side billing infrastructure.

Keep payment credentials, database connections, and privileged
billing operations on the server.

Validate customer identity, resource ownership, and authorization
before exposing billing operations to client-side components.

Displayed prices, usage limits, credit balances, and payment states
should not replace server-side validation or enforcement of
billing rules.

## Related Packages

| Package                         | Description                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------- |
| [Billing Core](../billing-core) | Shared billing behavior, state management, formatting, and wallet integrations. |
| [UI](../ui)                     | Accessible interface primitives and shared design tokens.                       |
| [Core](../senly)                | Programmable billing engine and financial operations.                           |
| [Nuxt](../nuxt)                 | Native billing infrastructure for Nuxt applications.                            |
| [React](../react)               | Framework-specific billing components for React.                                |
| [Svelte](../svelte)             | Framework-specific billing components for Svelte.                               |
| [Ingestion](../ingestion)       | Transform resource consumption into billable usage events.                      |
| [Sandbox](../sandbox)           | Local financial network simulation.                                             |
| [Studio](../studio)             | Inspection and administration of billing infrastructure.                        |

## Documentation

- [Vue Components](https://senly.dev/docs/ui/vue)
- [Nuxt Integration](https://senly.dev/docs/frameworks/nuxt)
- [Pricing Table](https://senly.dev/docs/ui/pricing-table)
- [Checkout](https://senly.dev/docs/ui/checkout)
- [Customer Portal](https://senly.dev/docs/ui/customer-portal)
- [Usage Metering](https://senly.dev/docs/metering)
- [Usage Limits](https://senly.dev/docs/usage-limits)
- [Wallet Integrations](https://senly.dev/docs/ui/wallets)
- [Senly UI](https://senly.dev/docs/senly-ui)
- [Theming](https://senly.dev/docs/senly-ui/theming)

## Contributing

Senly Vue is free and open-source software.

Contributions to billing components, accessibility,
framework integration, shared billing behavior, visual consistency,
testing, and documentation are welcome.

Follow the [contributing guide](../../CONTRIBUTING.md)
to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
