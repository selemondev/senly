<div align="center">
  <a href="https://senly.dev">
    <img src="apps/docs/public/logo-mark.svg" alt="Senly" width="72" />
  </a>
  <h1>Senly</h1>
  <p>Open-source billing infrastructure for TypeScript applications.</p>
  <p>
    <a href="https://senly.dev/docs">Documentation</a> ·
    <a href="https://senly.dev/ui">UI</a> ·
    <a href="https://senly.dev/schema">Schema</a> ·
    <a href="https://senly.dev/studio">Studio</a> ·
    <a href="https://senly.dev/cli">CLI</a>
  </p>
</div>

Senly is an open-source billing framework that lives inside TypeScript applications and stores every record in PostgreSQL or MySQL. It charges zero revenue fees and works with mobile money, stablecoins (`USDC` and `USDT`), and HTTP payments (`x402`).

Each part of the stack works as a reusable building block for TypeScript infrastructure. Developers can test the full billing flow with a local payment simulator and activate live payment providers through environment variables.

## Getting started

Senly requires Node.js 24 or later (or Bun), PostgreSQL or MySQL, and Redis. Initialize a project in the root directory with the CLI:

```bash
# npm
npx @senly/cli init

# pnpm
pnpm dlx @senly/cli init

# yarn
yarn dlx @senly/cli init

# bun
bunx @senly/cli init
```

The command creates the billing file, mounts the HTTP route, and applies the database tables. Follow the [Quickstart guide](https://senly.dev/docs) to finish setup and test a local payment.

## Building blocks

The framework combines six parts inside one TypeScript codebase:

- Billing core adds checkout, subscriptions, usage metering, invoices, refunds, seats, entitlements (access rules granted after payment), webhooks, plugins, and AI agent orders.
- UI includes checkout, pricing table, customer portal, invoice, and usage components for React, Vue, and Svelte, plus reusable interface components.
- Schema defines portable PostgreSQL and MySQL tables, inspects live databases, and applies safe migrations.
- Studio opens the local dashboard for billing records, test clocks, webhooks, background jobs, and the API Reference.
- The CLI initializes projects, applies database migrations, tests local payments, forwards webhooks, and inspects configuration.
- MCP exposes read-only diagnostics and policy-gated billing actions with per-currency spend limits for coding agents.

## Documentation

Read the full documentation at [senly.dev/docs](https://senly.dev/docs).

Guides cover each part of the platform:

- [Introduction](https://senly.dev/docs/introduction) explains how billing sits inside the application and database.
- [Quickstart](https://senly.dev/docs) walks through project setup and local payment simulation.
- [Payment providers](https://senly.dev/docs/providers) covers environment configuration for mobile money, stablecoins, and `x402`.
- [Billing components](https://senly.dev/docs/ui) documents prebuilt screens for React, Vue, and Svelte.
- [Schema](https://senly.dev/docs/schema/quickstart) documents portable table definitions and migrations for PostgreSQL and MySQL.
- [Studio](https://senly.dev/docs/studio) documents the local dashboard for billing records and test flows.
- [CLI](https://senly.dev/docs/cli) documents commands for setup, migrations, local testing, and diagnostics.
- [MCP](https://senly.dev/docs/mcp) documents policy-gated tools and read-only SQL access for coding agents.
- [API Reference](https://senly.dev/docs/api) documents HTTP endpoints, resource objects, and webhook events.

## Community

Ask questions and share ideas in [GitHub Discussions](https://github.com/selemondev/senly/discussions). Report bugs and request features in [GitHub Issues](https://github.com/selemondev/senly/issues).

## Security

Do not open a public issue for a security vulnerability. Report security issues privately through [GitHub Security Advisories](https://github.com/selemondev/senly/security/advisories/new). Include steps to reproduce the issue and the affected packages.

## License

Senly is open-source software under the MIT license.
