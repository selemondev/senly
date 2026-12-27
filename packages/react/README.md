<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly React</h1>

<p align="center">
  Composable billing interfaces for React applications.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ui/react">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/react">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly React provides the components and shared billing behavior
needed to build customer-facing billing experiences in React.

Built on Senly Billing Core and Senly UI, it brings pricing,
checkout, subscription management, usage visualization, and
payment interactions into a composable component ecosystem.

Developers can integrate complete billing interfaces into their
applications or compose individual components to build experiences
around their own products, business models, and design requirements.

## Features

- **[Pricing tables](https://senly.dev/docs/ui/pricing-table)** —
  Present products, pricing models, feature comparisons, and
  monthly or yearly billing intervals.
- **[Checkout](https://senly.dev/docs/ui/checkout)** —
  Build customer-facing checkout experiences connected to
  Senly's billing infrastructure.
- **[Customer portal](https://senly.dev/docs/ui/customer-portal)** —
  Provide interfaces for subscription management, plan changes,
  cancellations, and invoice history.
- **Usage visualization** — Present customer consumption
  and metered billing information.
- **Prepaid credits** — Display available credit balances
  and consumption.
- **[Wallet integrations](https://senly.dev/docs/ui/wallets)** —
  Support stablecoin payment experiences through connected wallets.
- **Accessibility** — Build on shared accessible interface
  primitives from Senly UI.
- **Customization** — Compose billing interfaces around your
  application's branding and design requirements.
- **Shared billing behavior** — Reuse the underlying state
  management, formatting, and interaction logic from Billing Core.

## Architecture

```mermaid
graph TD
    A[React Application] --> B[Senly React]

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

Senly React handles framework-specific rendering and integration,
while Billing Core provides shared billing behavior and Senly UI
provides the underlying interface primitives.

Financial operations remain the responsibility of the server-side
billing infrastructure.

## Components

| Component                                                    | Description                                               |
| ------------------------------------------------------------ | --------------------------------------------------------- |
| [Pricing Table](https://senly.dev/docs/ui/pricing-table)     | Product pricing, plan comparisons, and billing intervals. |
| [Checkout](https://senly.dev/docs/ui/checkout)               | Payment selection and customer checkout experiences.      |
| [Customer Portal](https://senly.dev/docs/ui/customer-portal) | Subscription management and customer billing information. |
| Usage Charts                                                 | Visualization of metered resource consumption.            |
| Credit Balances                                              | Presentation of available prepaid credits.                |
| [Wallets](https://senly.dev/docs/ui/wallets)                 | Wallet connections and stablecoin payment interactions.   |

Explore the [component documentation](https://senly.dev/docs/ui/react)
for available components, configuration, and usage examples.

## Getting Started

### Installation

Requires React 18.2 or later and a build tool that supports
CSS imports.

```sh
npm install @senlys/react
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add @senlys/react

# Yarn
yarn add @senlys/react

# Bun
bun add @senlys/react
```

</details>

### Basic Usage

Import the shared styles and render a checkout interface using
a configured checkout client.

`src/checkout.tsx`

```tsx
"use client";

import "@senlys/react/styles.css";
import { Checkout, type CheckoutClient } from "@senlys/react";

export function CheckoutPage({ client }: { client: CheckoutClient }) {
	return <Checkout client={client} merchant={{ name: "Acme" }} />;
}
```

Follow the [checkout guide](https://senly.dev/docs/ui/checkout)
to create a checkout session and configure the client.

## Building Billing Interfaces

Senly React can be used to build billing experiences for
applications, commerce frameworks, billing platforms, and
other products that require customer-facing financial interfaces.

Components can be integrated into existing application pages
without requiring a separate frontend application or prescribing
the surrounding application architecture.

Developers retain control over routing, authentication, layout,
branding, and the underlying billing infrastructure.

## Security

Billing interfaces operate against server-side billing infrastructure.

Keep payment credentials, database connections, and privileged
billing operations on the server. Validate customer identity,
resource ownership, and authorization before exposing billing
operations to client-side components.

## Related Packages

| Package                         | Description                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------- |
| [Billing Core](../billing-core) | Shared billing behavior, state management, formatting, and wallet integrations. |
| [UI](../ui)                     | Accessible interface primitives.                                                |
| [Core](../senly)                | Programmable billing engine and financial operations.                           |
| [Vue](../vue)                   | Framework-specific billing components for Vue.                                  |
| [Svelte](../svelte)             | Framework-specific billing components for Svelte.                               |
| [Sandbox](../sandbox)           | Local financial network simulation.                                             |
| [Studio](../studio)             | Inspection and administration of billing infrastructure.                        |

## Documentation

- [React Components](https://senly.dev/docs/ui/react)
- [Pricing Table](https://senly.dev/docs/ui/pricing-table)
- [Checkout](https://senly.dev/docs/ui/checkout)
- [Customer Portal](https://senly.dev/docs/ui/customer-portal)
- [Wallet Integrations](https://senly.dev/docs/ui/wallets)
- [Senly UI](https://senly.dev/docs/ui)

## Contributing

Contributions are welcome. Follow the
[contributing guide](../../CONTRIBUTING.md) to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
