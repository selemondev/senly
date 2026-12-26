<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Billing Core</h1>

<p align="center">
  Framework-independent foundations for billing interfaces.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ui">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/billing-core">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Billing Core provides the shared logic, state management,
formatting, and styles that power Senly's billing components
across React, Vue, and Svelte.

It separates billing behavior from framework-specific rendering,
allowing each integration to provide a consistent experience
without duplicating the underlying implementation.

## Features

- **Framework-independent logic** — Shared behavior without
  dependencies on a specific frontend framework.
- **State management** — State-driven billing interactions
  powered by XState.
- **Pricing** — Billing intervals, plan selection, pricing
  calculations, and currency presentation.
- **Checkout** — Payment method selection, checkout state,
  and payment interactions.
- **Customer portal** — Shared presentation logic for
  subscriptions, invoices, and account management.
- **Wallet integrations** — EVM, WalletConnect, Solana,
  and Tron.
- **Data visualization** — Shared utilities for presenting
  billing and usage data.
- **Shared styles** — Consistent styling across framework
  implementations.

## Architecture

Billing Core serves as the shared foundation for Senly's
framework-specific billing components.

```mermaid
graph TD
    A["@senly/react"] --> D["@senly/billing-core"]
    B["@senly/vue"] --> D
    C["@senly/svelte"] --> D

    D --> E[State Management]
    D --> F[Billing Logic]
    D --> G[Formatting]
    D --> H[Wallet Integrations]
    D --> I[Shared Styles]
```

Each framework handles its own rendering and integration while
Billing Core provides the underlying behavior.

## Getting Started

### Installation

Billing Core is an internal package within the Senly workspace
and is not published independently.

For application development, use the corresponding
[framework-specific billing components](https://senly.dev/docs/ui).

For workspace development, follow the
[project setup instructions](../../CONTRIBUTING.md#set-up-the-project).

### Basic Usage

The following example demonstrates shared pricing logic used
by framework-specific billing components.

```ts
import { hasYearlyPricing } from "@senly/billing-core";

const plans = [
	{
		id: "pro",
		name: "Pro",
		price: {
			monthly: "USD 20",
			yearly: "USD 200",
		},
		features: ["Team access"],
	},
];

const showYearly = hasYearlyPricing(plans);
```

## Related Packages

| Package             | Description                      |
| ------------------- | -------------------------------- |
| [React](../react)   | React billing components.        |
| [Vue](../vue)       | Vue billing components.          |
| [Svelte](../svelte) | Svelte billing components.       |
| [UI](../ui)         | Accessible interface primitives. |
| [Shared](../shared) | Common contracts and utilities.  |
| [Core](../senly)    | Senly's billing engine.          |

## Contributing

Contributions are welcome. Follow the
[contributing guide](../../CONTRIBUTING.md) to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
