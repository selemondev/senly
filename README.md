<h1 align="center">
  <a href="https://senly.dev">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.png" />
      <source media="(prefers-color-scheme: light)" srcset=".github/assets/banner-light.png" />
      <img src=".github/assets/banner-dark.png" alt="Senly. Billing Infrastructure For The Modern Era." width="100%" />
    </picture>
  </a>
</h1>

<div align="center">

[![CI](https://github.com/selemondev/senly/actions/workflows/ci.yml/badge.svg?branch=dev)](https://github.com/selemondev/senly/actions/workflows/ci.yml?query=branch%3Adev)

<!-- automd:badges name="@senlys/core" github="selemondev/senly" license licenseBranch="dev" no-npmDownloads -->

[![npm version](https://img.shields.io/npm/v/@senlys/core)](https://npmjs.com/package/@senlys/core)
[![license](https://img.shields.io/github/license/selemondev/senly)](https://github.com/selemondev/senly/blob/dev/LICENSE)

<!-- /automd -->

</div>

<p align="center">
  <a href="https://senly.dev/docs">Documentation</a> ·
  <a href="https://senly.dev/ui">UI</a> ·
  <a href="https://senly.dev/schema">Schema</a> ·
  <a href="https://senly.dev/studio">Studio</a> ·
  <a href="https://senly.dev/cli">CLI</a>
</p>

Senly is an open-source, framework-agnostic billing framework for TypeScript.

It provides the primitives, tooling, and extensible infrastructure to build
billing systems directly into your applications. From subscriptions and
usage-based billing to mobile money, stablecoins, and machine-to-machine
payments, Senly lets you define how your billing infrastructure works.

Whether you're adding billing to an existing application, extending a commerce
framework, or building an entire billing platform, Senly provides the foundation.

## Why Senly?

Billing should be a programmable part of your application.

Engineers should have the freedom to define their own billing models, extend
their data schemas, introduce new functionality, and decide how payments are
collected and settled.

Senly brings the underlying infrastructure together in a modular ecosystem
without prescribing the product or business model you build on top of it.

- **Programmable** — Define and extend billing behavior directly in your code.
- **Extensible** — Introduce new functionality through plugins, custom schemas,
  and integrations.
- **Framework-agnostic** — Integrate with your existing TypeScript stack.
- **Payment flexibility** — Support mobile money, stablecoins, and x402 payments
  using your own credentials.
- **Ownership** — Run on your own infrastructure, retain your billing data,
  and keep your revenue. Senly takes no share of your transactions.
- **Open source** — Build, modify, and distribute your own solutions under
  the MIT license.

## Ecosystem

Senly is composed of interoperable packages covering the development,
operation, and extension of billing systems.

| Package                                       | Description                                                                                        |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [Core](https://senly.dev/docs)                | Billing engine, subscriptions, invoices, checkout, entitlements, and payments.                     |
| [Schema](https://senly.dev/schema)            | Type-safe schema definitions, extensible data models, and SQL generation for PostgreSQL and MySQL. |
| [Ingestion](https://senly.dev/docs/ingestion) | Transform application activity, streams, timers, and hardware readings into billable usage events. |
| [UI](https://senly.dev/ui)                    | Accessible interface primitives and billing components for React, Vue, and Svelte.                 |
| [Studio](https://senly.dev/studio)            | Inspect billing records, webhook deliveries, background jobs, and test clocks.                     |
| [CLI](https://senly.dev/cli)                  | Project initialization, migrations, diagnostics, and local payment testing.                        |
| [Sandbox](https://senly.dev/docs/sandbox)     | Simulate mobile money and stablecoin networks without moving real funds.                           |
| [Webhooks](https://senly.dev/docs/webhooks)   | Webhook signing, verification, and event deduplication.                                            |
| [Email](https://senly.dev/docs/email)         | Transactional email infrastructure with configurable providers.                                    |
| [MCP](https://senly.dev/docs/mcp)             | Billing documentation and developer tooling accessible to AI agents.                               |

## Payments

Senly supports independently configured payment rails, allowing applications
to choose how they collect and settle payments.

- [Mobile money](https://senly.dev/docs/payments) — M-PESA through Daraja.
- [Stablecoins](https://senly.dev/docs/payments) — USDC on EVM and Solana,
  and USDT on Tron.
- [x402](https://senly.dev/docs/x402) — HTTP-native payments and
  machine-to-machine commerce.

Use one payment rail or combine multiple rails within the same application.

## Contributing

Senly is free and open-source software. Contributions to the framework,
its ecosystem, and documentation are welcome.

- [Contributing Guide](CONTRIBUTING.md)
- [GitHub Discussions](https://github.com/selemondev/senly/discussions)
- [Report an Issue](https://github.com/selemondev/senly/issues)

[Code of Conduct](CODE_OF_CONDUCT.md) · [Security Policy](SECURITY.md)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
