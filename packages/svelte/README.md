<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Svelte</h1>

<p align="center">
  Composable billing interfaces for Svelte applications.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ui/svelte">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/svelte">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Svelte provides the components and shared billing behavior
needed to build customer-facing billing experiences in Svelte.

Built on Senly Billing Core and Senly UI, it brings pricing,
checkout, subscription management, usage visualization, and
payment interactions into a composable component ecosystem.

Developers can integrate complete billing interfaces into their
applications or compose individual components to build experiences
around their own products, business models, and design requirements.

## Features

- **Native Svelte integration** — Billing components designed
  for Svelte 5 applications.
- **[Pricing tables](https://senly.dev/docs/ui/pricing-table)** —
  Present products, pricing models, feature comparisons,
  and billing intervals.
- **[Checkout](https://senly.dev/docs/ui/checkout)** —
  Build customer-facing payment experiences with payment
  selection and transaction status updates.
- **[Customer portal](https://senly.dev/docs/ui/customer-portal)** —
  Provide interfaces for subscription management, invoice
  history, and billing information.
- **Usage visualization** — Present metered consumption,
  resource allowances, and remaining usage.
- **[Usage alerts](https://senly.dev/docs/usage-limits)** —
  Allow customers to configure consumption thresholds
  and notification preferences.
- **Prepaid credits** — Display available credit balances
  and consumption.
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
    A[Svelte Application] --> B[Senly Svelte]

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

Senly Svelte handles framework-specific rendering and integration,
while Billing Core provides shared billing behavior and Senly UI
provides the underlying interface primitives.

Financial operations remain the responsibility of the server-side
billing infrastructure.

## Components

| Component                                                    | Description                                                          |
| ------------------------------------------------------------ | -------------------------------------------------------------------- |
| [Pricing Table](https://senly.dev/docs/ui/pricing-table)     | Product pricing, plan comparisons, and billing intervals.            |
| [Checkout](https://senly.dev/docs/ui/checkout)               | Payment selection, transaction status, and checkout experiences.     |
| [Customer Portal](https://senly.dev/docs/ui/customer-portal) | Subscription management, invoices, and customer billing information. |
| Usage Meters                                                 | Visualization of resource consumption and usage allowances.          |
| Credit Balances                                              | Presentation of available prepaid credits.                           |
| [Usage Alerts](https://senly.dev/docs/usage-limits)          | Customer-configurable consumption thresholds and notifications.      |
| [Wallets](https://senly.dev/docs/ui/wallets)                 | Wallet connections and stablecoin payment interactions.              |

Explore the [Svelte documentation](https://senly.dev/docs/ui/svelte)
for available components, configuration, and usage examples.

## Getting Started

### Installation

Requires Svelte 5.57 or later and a build tool that supports
CSS imports.

```sh
npm install @senlys/svelte
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add @senlys/svelte

# Yarn
yarn add @senlys/svelte

# Bun
bun add @senlys/svelte
```

</details>

### Basic Usage

Import the shared styles and render usage meters within
a Svelte component.

`src/lib/Usage.svelte`

```svelte
<script lang="ts">
  import "@senlys/svelte/styles.css";
  import { UsageMeters } from "@senlys/svelte";

  const meters = [
    {
      id: "storage",
      name: "Storage",
      used: 4,
      limit: 10,
      unit: "GB",
    },
  ];
</script>

<UsageMeters {meters} />
```

This example presents storage consumption against a defined
usage allowance.

Applications can populate these components with usage information
retrieved from their server-side billing infrastructure.

See the [metering documentation](https://senly.dev/docs/metering)
for configuring meters and consumption-based billing.

## Building Billing Interfaces

Senly Svelte provides reusable billing components for applications,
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

Senly Svelte provides the interface layer without prescribing
the architecture of the surrounding application.

## Security

Billing interfaces operate against server-side billing infrastructure.

Keep payment credentials, database connections, and privileged
billing operations on the server.

Validate customer identity, resource ownership, and authorization
before exposing billing operations to client-side components.

Displayed usage limits, credit balances, and payment states
should not replace server-side enforcement of billing rules.

## Related Packages

| Package                         | Description                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------- |
| [Billing Core](../billing-core) | Shared billing behavior, state management, formatting, and wallet integrations. |
| [UI](../ui)                     | Accessible interface primitives.                                                |
| [Core](../senly)                | Programmable billing engine and financial operations.                           |
| [React](../react)               | Framework-specific billing components for React.                                |
| [Vue](../vue)                   | Framework-specific billing components for Vue.                                  |
| [Ingestion](../ingestion)       | Transform resource consumption into billable usage events.                      |
| [Sandbox](../sandbox)           | Local financial network simulation.                                             |
| [Studio](../studio)             | Inspection and administration of billing infrastructure.                        |

## Documentation

- [Svelte Components](https://senly.dev/docs/ui/svelte)
- [Pricing Table](https://senly.dev/docs/ui/pricing-table)
- [Checkout](https://senly.dev/docs/ui/checkout)
- [Customer Portal](https://senly.dev/docs/ui/customer-portal)
- [Usage Metering](https://senly.dev/docs/metering)
- [Usage Limits](https://senly.dev/docs/usage-limits)
- [Wallet Integrations](https://senly.dev/docs/ui/wallets)
- [Senly UI](https://senly.dev/docs/ui)

## Contributing

Senly Svelte is free and open-source software.

Contributions to billing components, accessibility,
framework integration, shared billing behavior, and
documentation are welcome.

Follow the [contributing guide](../../CONTRIBUTING.md)
to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
