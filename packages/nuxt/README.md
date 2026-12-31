<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Nuxt</h1>

<p align="center">
  Native billing infrastructure for Nuxt applications.
</p>

<p align="center">
  <a href="https://senly.dev/docs/frameworks/nuxt">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/nuxt">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Nuxt integrates Senly's programmable billing infrastructure
directly into Nuxt applications through a dedicated Nuxt module.

It brings together the billing engine, server-side configuration,
and Vue billing components within the Nuxt ecosystem, allowing
developers to build and extend billing functionality using familiar
framework conventions.

Whether you're integrating subscriptions into an existing application
or building a billing-driven product, Senly Nuxt provides the
framework-specific foundation.

## Features

- **Native Nuxt integration** — Configure Senly through a dedicated
  Nuxt module.
- **Server-side billing** — Integrate billing operations directly
  into your application's server infrastructure.
- **[Subscription checkout](https://senly.dev/docs/frameworks/nuxt)** —
  Provide checkout experiences for subscription-based products.
- **[Customer portal](https://senly.dev/docs/ui/customer-portal)** —
  Allow customers to manage subscriptions, invoices, and billing details.
- **[Vue billing components](https://senly.dev/docs/ui/vue)** —
  Compose pricing tables, usage charts, checkout interfaces,
  and prepaid credit balances.
- **Versioned configuration** — Configure the billing instance
  against an explicit Senly API version.
- **Infrastructure ownership** — Retain control over your database,
  payment credentials, and deployment environment.
- **Customization** — Build billing experiences around your
  application's requirements and interface.

## Architecture

```mermaid
graph TD
    A[Nuxt Application] --> B[Senly Nuxt Module]

    B --> C[Senly Core]
    B --> D[Senly Vue]

    C --> E[Billing Operations]
    C --> F[PostgreSQL]
    C --> G[Redis]
    C --> H[Payment Integrations]

    D --> I[Checkout]
    D --> J[Customer Portal]
    D --> K[Billing Components]
```

Senly Nuxt connects the underlying billing infrastructure with
Nuxt's application architecture and Senly's Vue component ecosystem.

## Getting Started

### Requirements

| Requirement | Supported version                  |
| ----------- | ---------------------------------- |
| Node.js     | 24 or later                        |
| Nuxt        | 4.7 or later within the 4.x series |
| Database    | PostgreSQL                         |
| Redis       | Standalone Redis                   |

### Installation

The Nuxt module is not currently available on npm.

Follow the [manual setup guide](https://senly.dev/docs/frameworks/nuxt#manual-setup)
to integrate Senly into a Nuxt application.

### Basic Usage

If you already have the Nuxt module available in your project,
register it in your Nuxt configuration.

`nuxt.config.ts`

```ts
export default defineNuxtConfig({
	modules: ["@senlys/nuxt"],
});
```

Define your billing configuration at the project root.

`billing.ts`

```ts
import { defineSenlyConfig } from "@senlys/nuxt/config";

export default defineSenlyConfig({
	version: "2026-12-27",
	database: "postgres",
	trustSocketAddress: true,
});
```

For payments, pass the [provider registrations](https://senly.dev/docs/payments#register-providers)
to `defineSenlyConfig` in `billing.ts`. Keep credentials in the server
environment. See the [Nuxt integration guide](https://senly.dev/docs/frameworks/nuxt)
for database configuration, deployment requirements and trusted networks.

## Billing Interfaces

Senly Nuxt works with Senly's Vue billing components to provide
application-facing billing experiences.

| Component                                                    | Description                                                       |
| ------------------------------------------------------------ | ----------------------------------------------------------------- |
| [Pricing Table](https://senly.dev/docs/ui/pricing-table)     | Present products, pricing models, and billing intervals.          |
| [Checkout](https://senly.dev/docs/ui/checkout)               | Provide customer-facing payment and subscription experiences.     |
| [Customer Portal](https://senly.dev/docs/ui/customer-portal) | Manage subscriptions, invoices, and customer billing information. |
| [Vue Components](https://senly.dev/docs/ui/vue)              | Compose billing interfaces within existing application pages.     |

Developers can use the provided components or build their own
interfaces around Senly's billing infrastructure.

## Related Packages

| Package                         | Description                                                        |
| ------------------------------- | ------------------------------------------------------------------ |
| [Core](../senly)                | Programmable billing engine and financial operations.              |
| [Vue](../vue)                   | Framework-specific billing components for Vue.                     |
| [Billing Core](../billing-core) | Shared billing behavior, state management, and presentation logic. |
| [UI](../ui)                     | Accessible interface primitives.                                   |
| [Schema](../schema)             | Extensible database definitions and SQL generation.                |
| [CLI](../cli)                   | Project initialization, migrations, and development tooling.       |
| [Sandbox](../sandbox)           | Local financial network simulation.                                |

## Documentation

- [Nuxt Integration](https://senly.dev/docs/frameworks/nuxt)
- [Manual Setup](https://senly.dev/docs/frameworks/nuxt#manual-setup)
- [Vue Components](https://senly.dev/docs/ui/vue)
- [Billing Configuration](https://senly.dev/docs/configuration)
- [Checkout](https://senly.dev/docs/checkout)
- [Customer Portal](https://senly.dev/docs/ui/customer-portal)

## Contributing

Contributions are welcome. Follow the
[contributing guide](../../CONTRIBUTING.md) to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
