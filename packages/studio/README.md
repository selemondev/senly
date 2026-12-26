<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Studio</h1>

<p align="center">
  An interactive development and inspection environment for billing infrastructure.
</p>

<p align="center">
  <a href="https://senly.dev/docs/studio/launch">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/studio">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Studio provides a browser-based environment for inspecting,
developing, and debugging billing infrastructure.

It connects directly to your configured Senly instance, bringing
billing resources, payment activity, webhook deliveries, background
jobs, test clocks, and API exploration into a unified interface.

Whether you're integrating billing into an application or building
an entire billing platform, Studio gives you visibility into the
underlying infrastructure throughout development.

Studio runs locally against your application's billing instance
and database.

## Features

- **Customer management** — Explore customer records, subscriptions,
  invoices, and associated billing activity.
- **Billing resources** — Inspect products, prices, subscriptions,
  invoices, and payment records.
- **Payment inspection** — Examine payment activity and
  investigate transaction outcomes.
- **Usage inspection** — Explore metered consumption and
  customer billing data.
- **[Webhook deliveries](https://senly.dev/docs/studio/webhooks)** —
  Inspect event payloads, delivery attempts, and responses.
- **Background jobs** — Inspect asynchronous billing operations
  and background processing.
- **[Test clocks](https://senly.dev/docs/test-clocks)** —
  Inspect simulated billing time and subscription lifecycles.
- **API exploration** — Discover billing operations through
  the integrated API reference.
- **[Read-only mode](https://senly.dev/docs/studio/access)** —
  Inspect billing infrastructure without modifying records.
- **Local execution** — Connect directly to your existing
  Senly instance using your application's configuration.

## Architecture

Studio operates against a configured billing instance rather
than maintaining a separate billing system.

```mermaid
graph TD
    A[Browser] --> B[Senly Studio]
    B --> C[Configured Senly Instance]

    C --> D[Billing Resources]
    C --> E[Payment Integrations]
    C --> F[Background Jobs]
    C --> G[Webhook Infrastructure]

    D --> H[PostgreSQL or MySQL]
    F --> I[Redis]
    E --> J[Payment Networks]

    B --> K[API Reference]
    B --> L[Test Clocks]
```

Studio provides an interactive interface into the same billing
infrastructure used by your application.

Your application remains the owner of its database, billing
configuration, payment credentials, and business logic.

## Getting Started

### Installation

Requires Node.js 24 or later, or Bun.

```sh
npm install -D @senlys/studio
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add -D @senlys/studio

# Yarn
yarn add -D @senlys/studio

# Bun
bun add -D @senlys/studio
```

</details>

### Launch Studio

Studio requires a configured Senly instance exported from
your application.

The following example assumes your billing instance is
defined in `src/billing.ts`.

```sh
NODE_ENV=development npx studio --instance ./src/billing.ts --read-only --no-open
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
NODE_ENV=development pnpm exec studio --instance ./src/billing.ts --read-only --no-open

# Yarn
NODE_ENV=development yarn studio --instance ./src/billing.ts --read-only --no-open

# Bun
NODE_ENV=development bun run studio --instance ./src/billing.ts --read-only --no-open
```

</details>

Open the local address printed in the terminal.

If you do not have a configured billing instance, follow
the [getting started guide](https://senly.dev/docs) or initialize
your project using Senly CLI.

```sh
npx @senlys/cli init
```

## Launch Options

| Option              | Description                                                  |
| ------------------- | ------------------------------------------------------------ |
| `--instance <path>` | Path to the configured billing instance module.              |
| `--read-only`       | Restrict the session to inspection without mutations.        |
| `--no-open`         | Print the local URL without automatically opening a browser. |
| `--port <number>`   | Select a port between 4983 and 4993.                         |
| `--help`            | Display available launch options.                            |

## Development Workflow

Studio works alongside Senly CLI and Sandbox to provide
a local development environment for billing infrastructure.

```mermaid
graph LR
    A[Initialize with CLI] --> B[Build Billing Logic]
    B --> C[Simulate with Sandbox]
    C --> D[Inspect with Studio]
    D --> E[Validate Behavior]
    E --> B
```

Developers can initialize billing infrastructure, implement
application-specific workflows, simulate financial transactions,
and inspect their effects on billing resources without moving
real funds.

### Billing Inspection

Explore the relationships between billing resources, including
customers, subscriptions, invoices, and payment records.

Studio provides visibility into the state of the billing
engine as applications execute financial workflows.

### Webhook Debugging

Inspect webhook payloads, delivery attempts, and responses
to understand how billing events propagate through
connected applications.

See the [webhook documentation](https://senly.dev/docs/studio/webhooks)
for supported inspection and debugging workflows.

### Simulated Billing Lifecycles

Use Studio alongside test clocks and payment simulations
to inspect subscription renewals, invoice generation,
and payment-related state changes during development.

See [Test Clocks](https://senly.dev/docs/test-clocks)
for simulated billing time and lifecycle testing.

## Access and Security

Studio is intended for local development and inspection.

Because it connects directly to a configured billing instance,
its access is determined by the underlying application
configuration and Studio's access controls.

- Prefer `--read-only` when inspecting billing records.
- Keep Studio restricted to trusted development environments.
- Do not expose Studio directly to public networks.
- Protect database credentials and payment provider configuration.
- Use development databases and simulated payment integrations
  when testing financial workflows.

See [Studio Access Controls](https://senly.dev/docs/studio/access)
for configuration and operational boundaries.

## Related Packages

| Package                   | Description                                                            |
| ------------------------- | ---------------------------------------------------------------------- |
| [Core](../senly)          | Programmable billing engine and financial operations.                  |
| [CLI](../cli)             | Project initialization, migrations, diagnostics, and event simulation. |
| [Sandbox](../sandbox)     | Local mobile money and stablecoin network simulation.                  |
| [Schema](../schema)       | Extensible database definitions and SQL compilation.                   |
| [Webhooks](../webhooks)   | Webhook signing, verification, and event deduplication.                |
| [Ingestion](../ingestion) | Usage collection and consumption measurement.                          |
| [Logger](../logger)       | Structured logging and contextual event records.                       |
| [UI](../ui)               | Accessible interface primitives.                                       |
| [MCP](../mcp)             | Agent-accessible documentation and billing tools.                      |

## Documentation

- [Studio Overview](https://senly.dev/docs/studio)
- [Launch Studio](https://senly.dev/docs/studio/launch)
- [Local Development Workflow](https://senly.dev/docs/studio/local-workflow)
- [Access Controls](https://senly.dev/docs/studio/access)
- [Webhook Deliveries](https://senly.dev/docs/studio/webhooks)
- [Test Clocks](https://senly.dev/docs/test-clocks)
- [Troubleshooting](https://senly.dev/docs/studio/troubleshooting)

## Contributing

Senly Studio is free and open-source software.

Contributions to billing inspection, developer tooling,
interface components, debugging workflows, accessibility,
and documentation are welcome.

Follow the [contributing guide](../../CONTRIBUTING.md)
to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
