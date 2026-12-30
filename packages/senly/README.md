<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Core</h1>

<p align="center">
  The programmable engine for building billing infrastructure.
</p>

<p align="center">
  <a href="https://senly.dev/docs/manual-setup">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/senly">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Core is the foundational billing engine of the Senly ecosystem.

It provides the server-side primitives, resource contracts, lifecycle
management, payment integrations, and extension mechanisms required
to build programmable billing systems in TypeScript.

Core embeds directly into your application, allowing you to define
how billing operations execute, how financial resources interact,
and how payments are collected and reconciled.

Whether you're adding billing to an application, extending a commerce
framework, or building an entire billing platform, Senly Core
provides the underlying engine.

## Why Senly Core?

Billing infrastructure should be programmable, extensible, and
owned by the application that depends on it.

Senly Core brings together the underlying machinery for billing
without prescribing the product, interface, or business model
built on top of it.

Developers retain ownership of their database, application logic,
payment credentials, deployment infrastructure, and revenue.

## Features

### Billing

- **Products and prices** — Define products, pricing models,
  billing intervals, and consumption-based pricing.
- **[Checkout](https://senly.dev/docs/checkout)** — Create
  one-time payment and subscription checkout sessions.
- **[Subscriptions](https://senly.dev/docs/subscriptions)** —
  Manage subscription lifecycles, renewals, plan changes,
  cancellations, and payment recovery.
- **[Invoices](https://senly.dev/docs/invoices)** — Generate,
  finalize, and manage invoices throughout their lifecycle.
- **[Usage metering](https://senly.dev/docs/metering)** —
  Record and aggregate resource consumption for metered billing.
- **Prepaid credits** — Account for prepaid consumption
  and applicable usage overages.
- **Entitlements** — Associate products and subscriptions
  with feature access, usage allowances, and benefits.
- **Credit notes and refunds** — Represent financial adjustments
  and payment reversals.

### Payments

- **[Hosted checkout](https://senly.dev/docs/payments/paystack)** —
  Collect card and mobile money payments through Paystack hosted checkout.
- **[Mobile money](https://senly.dev/docs/payments)** —
  Integrate M-PESA through Daraja using your own credentials.
- **Stablecoins** — Accept USDC and USDT on EVM networks and Solana,
  and USDT on Tron.
- **[x402](https://senly.dev/docs/x402)** —
  Support HTTP-native payments and paid API resources.
- **Payment orchestration** — Coordinate payment attempts,
  confirmations, callbacks, and reconciliation.
- **Multiple payment rails** — Configure supported payment
  networks within the same billing instance.
- **[Currency-aware accounting](https://senly.dev/docs/concepts/money)** —
  Maintain separate monetary amounts, balances, and totals
  for each currency.

### Infrastructure

- **Framework-agnostic** — Integrate with supported TypeScript
  frameworks and server runtimes.
- **Database ownership** — Store billing resources in your
  own PostgreSQL or MySQL database.
- **[Plugin architecture](https://senly.dev/docs/plugins)** —
  Extend billing functionality through composable plugins.
- **Schema extensibility** — Extend the underlying data model
  through Senly Schema.
- **Versioned APIs** — Configure billing instances against
  explicitly supported API versions.
- **Idempotency** — Identify retried operations through
  idempotency keys where supported.
- **State machines** — Centralize lifecycle transition rules
  for financial resources.
- **Background processing** — Coordinate asynchronous
  billing operations through background jobs.
- **[Webhooks](https://senly.dev/docs/webhooks)** —
  Integrate billing events into external application workflows.
- **Transactional email** — Configure email providers,
  branding, and custom email writers.
- **Structured errors and logging** — Observe and diagnose
  billing operations through consistent error contracts
  and contextual logging.

## Architecture

Senly Core coordinates the underlying infrastructure required
to execute billing operations.

```mermaid
graph TD
    A[Application Logic] --> C[Senly Core]
    B[HTTP Requests] --> C

    C --> D[Billing Resources]
    C --> E[Plugins]
    C --> F[Payment Integrations]
    C --> G[Background Processing]

    D --> H[State Machines]
    D --> I[Database Adapters]

    I --> J[PostgreSQL]
    I --> K[MySQL]

    F --> L[Mobile Money]
    F --> M[Stablecoins]
    F --> N[x402]
    F --> S[Hosted Checkout]

    G --> O[Redis]

    C --> P[Webhooks]
    C --> Q[Transactional Email]
    C --> R[Logging and Errors]
```

Core provides the billing runtime while the surrounding ecosystem
provides schema compilation, usage ingestion, interface components,
simulation, observability, and development tooling.

Applications determine how these capabilities are composed
and exposed to their users.

## Getting Started

### Requirements

| Requirement         | Supported configuration                    |
| ------------------- | ------------------------------------------ |
| Runtime             | Node.js 24 or later, or Bun                |
| Language            | TypeScript                                 |
| Database            | PostgreSQL or MySQL                        |
| Redis               | Supported ioredis or Upstash configuration |
| Payment credentials | Required for live payment integrations     |

Live payment credentials are not required for local payment simulation.

### Installation

```sh
npm install @senlys/core bullmq
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add @senlys/core bullmq

# Yarn
yarn add @senlys/core bullmq

# Bun
bun add @senlys/core bullmq
```

</details>

Alternatively, initialize a complete Senly integration using
the [CLI](https://senly.dev/docs/cli/init).

| Package manager | Command                     |
| --------------- | --------------------------- |
| npm             | `npx @senlys/cli init`      |
| pnpm            | `pnpm dlx @senlys/cli init` |
| Yarn            | `yarn dlx @senlys/cli init` |
| Bun             | `bunx @senlys/cli init`     |

The CLI guides you through framework selection, configuration,
dependency installation, and database setup.

### Initialize the Billing Engine

Senly exposes `createSenly` as the entry point for constructing
a configured billing instance.

```ts
import { createSenly, type SenlyOptions } from "@senlys/core";

export function createBilling(options: Omit<SenlyOptions, "version">) {
	return createSenly({
		...options,
		version: "2026-12-27",
	});
}
```

Every billing instance requires an explicitly supported API version.

Follow the [manual setup guide](https://senly.dev/docs/manual-setup)
to configure your database, Redis connection, payment integrations,
and application routes.

### Basic Usage

Interact with the billing instance directly from server-side
application code.

`src/products.ts`

```ts
import { billing } from "./billing";

const product = await billing.products.create({
	name: "Pro",
});
```

`src/customers.ts`

```ts
import { billing } from "./billing";

const { data: customers } = await billing.customers.list({
	limit: 10,
});
```

### Create a Checkout Session

Create a checkout session using a customer and price authorized
by your application.

```ts
import { billing } from "./billing";

export async function startCheckout(
	customerId: string,
	priceId: string,
	attemptId: string,
) {
	const checkout = await billing.checkout.sessions.create(
		{
			mode: "SUBSCRIPTION",
			customer_id: customerId,
			line_items: [
				{
					price_id: priceId,
					quantity: 1,
				},
			],
			success_url: "/welcome",
			cancel_url: "/pricing",
		},
		{
			idempotencyKey: `checkout-${customerId}-${priceId}-${attemptId}`,
		},
	);

	if (checkout.url === null) {
		throw new Error("Checkout URL unavailable");
	}

	return checkout.url;
}
```

Customer identity and price authorization remain the responsibility
of the surrounding application.

Reuse the same idempotency key when retrying the same request.

See the [checkout documentation](https://senly.dev/docs/checkout)
for session configuration and payment workflows.

## Billing Resources

Core exposes programmable resources that can be composed
into application-specific billing workflows.

| Resource          | Responsibility                                   |
| ----------------- | ------------------------------------------------ |
| Customers         | Customer identities and billing relationships.   |
| Products          | Billable products and services.                  |
| Prices            | Pricing models and billing intervals.            |
| Subscriptions     | Recurring billing agreements and lifecycles.     |
| Invoices          | Financial obligations and payment records.       |
| Checkout sessions | Customer-facing payment workflows.               |
| Payment intents   | Payment initiation and confirmation.             |
| Payment receipts  | Recorded incoming payments and their resolution. |
| Meters            | Definitions of billable consumption.             |
| Meter events      | Recorded resource consumption.                   |
| Credits           | Prepaid consumption and applicable balances.     |
| Entitlements      | Feature access, benefits, and usage allowances.  |
| Credit notes      | Adjustments to invoiced amounts.                 |
| Refunds           | Payment reversal workflows.                      |
| Webhooks          | Event-driven application integrations.           |

Refer to the [API reference](https://senly.dev/docs/api)
for resource contracts and supported operations.

## Money and Currencies

Financial amounts are represented as integers in minor units,
paired with their corresponding three-letter ISO currency codes.

Amounts belonging to different currencies are not combined
into a single monetary total.

```ts
import { shared } from "@senlys/core";

const totals = shared.totalsByCurrency([
	shared.money(150_000, "KES"),
	shared.money(5_000, "KES"),
	shared.money(1_500, "USD"),
	shared.money(500, "USD"),
]);

const kesTotal = totals.get("KES");
const usdTotal = totals.get("USD");

if (kesTotal && usdTotal) {
	console.log(shared.formatMoney(kesTotal));
	console.log(shared.formatMoney(usdTotal));
}
```

Stablecoin payments in supported USDC and USDT integrations
are recorded as USD at nominal parity.

Senly does not perform foreign exchange or guarantee
stablecoin redemption values.

See [Money and Currencies](https://senly.dev/docs/concepts/money)
for monetary representation, currency isolation, and arithmetic.

## Payment Infrastructure

Register [payment providers](https://senly.dev/docs/payments) in
`createSenly({ providers })`. Install `@senlys/provider` once and import each
provider from its own entry point.

| Payment rail    | Network         | Asset or currency                    |
| --------------- | --------------- | ------------------------------------ |
| Hosted checkout | Paystack        | NGN, GHS, KES, ZAR, USD, XOF         |
| Mobile money    | M-PESA / Daraja | KES                                  |
| Stablecoins     | EVM             | USDC, USDT                           |
| Stablecoins     | Solana          | USDC, USDT                           |
| Stablecoins     | Tron            | USDT                                 |
| HTTP payments   | x402            | Supported facilitator configurations |

Applications can configure one or multiple supported payment
rails according to their business requirements.

Payment credentials remain within the application's server-side
infrastructure. Senly does not take custody of customer funds
or charge a percentage of transactions.

Underlying payment providers, networks, and infrastructure
services may impose their own fees and requirements.

## Extensibility

Core is designed to participate in independently developed
applications, frameworks, and billing platforms.

Its plugin architecture allows developers to extend billing
functionality without modifying the core implementation.

```mermaid
graph TD
    A[Application Configuration] --> E[Senly Core]
    B[Built-in Plugins] --> E
    C[Custom Plugins] --> E
    D[Schema Extensions] --> E

    E --> F[Configured Billing Instance]

    F --> G[Application Workflows]
    F --> H[Custom Functionality]
    F --> I[Billing APIs]
    F --> J[Event Integrations]
```

Supported extension points allow developers to introduce
application-specific functionality, data models, integrations,
and billing workflows.

See the [plugin documentation](https://senly.dev/docs/plugins)
and [Senly Schema](https://senly.dev/docs/schema) for extension
and composition mechanisms.

## Agentic Commerce

Senly Core includes infrastructure for economic interactions
involving autonomous agents and programmable software.

Applications can integrate agent identities, per-currency
spending limits, approval workflows, and paid HTTP resources
through supported agentic commerce functionality.

This enables billing systems to account for resource
consumption and payment interactions between software systems,
rather than exclusively between businesses and human customers.

See the [agentic commerce documentation](https://senly.dev/docs/agents)
and [x402 integration](https://senly.dev/docs/x402).

## Local Development

Senly Core integrates with the surrounding developer tooling
to provide a local billing development environment.

```mermaid
graph LR
    A[Senly CLI] --> B[Senly Core]
    B --> C[Senly Sandbox]
    C --> B
    B --> D[Senly Studio]
    D --> E[Inspect and Validate]
```

- **CLI** — Initialize projects, manage migrations,
  diagnose infrastructure, and trigger payment events.
- **Sandbox** — Simulate mobile money and stablecoin networks.
- **Studio** — Inspect billing resources, webhook deliveries,
  background jobs, and test clocks.
- **MCP** — Discover documentation, API contracts,
  and permission-controlled billing tools.

Developers can exercise billing workflows without moving
real funds or requiring live payment provider credentials.

## Package Entry Points

Core exposes dedicated entry points for server-side integration
and supporting functionality.

| Entry point                   | Responsibility                                                              |
| ----------------------------- | --------------------------------------------------------------------------- |
| `@senlys/core`                | Billing instance, resource contracts, initialization, and shared utilities. |
| `@senlys/core/plugins`        | Built-in billing plugins.                                                   |
| `@senlys/core/schemas`        | Request and response schemas.                                               |
| `@senlys/core/errors`         | Structured error contracts.                                                 |
| `@senlys/core/storage`        | Storage adapters.                                                           |
| `@senlys/core/redis`          | Redis integration utilities.                                                |
| `@senlys/core/logger`         | Logging infrastructure.                                                     |
| `@senlys/core/openapi`        | OpenAPI generation.                                                         |
| `@senlys/core/security`       | Security-related utilities.                                                 |
| `@senlys/provider/paystack`   | Paystack checkout, refunds and webhooks.                                    |
| `@senlys/provider/daraja`     | Daraja PayBill URL registration utilities.                                  |
| `@senlys/provider/dev-chains` | Local blockchain development utilities.                                     |

## Use Cases

Senly Core provides the underlying billing engine for:

- SaaS applications.
- Commerce frameworks and marketplaces.
- Billing and monetization platforms.
- Mobile money applications.
- Stablecoin-native applications.
- AI infrastructure and agentic commerce.
- API and resource marketplaces.
- Telecommunications and consumption-based services.
- Hardware and IoT billing systems.
- Custom financial workflows.

The surrounding application determines the product,
business model, and customer experience.

## Security

Billing infrastructure operates across financial, application,
and external provider boundaries.

Applications integrating Senly Core are responsible for:

- Authenticating users and authorizing billing operations.
- Validating customer and resource ownership.
- Protecting payment credentials and database connections.
- Configuring trusted network boundaries.
- Operating supported database and Redis deployments.
- Handling applicable regulatory and compliance requirements.
- Reviewing database migrations before applying them.

Keep privileged billing operations and payment credentials
on the server.

Report security vulnerabilities through the
[security policy](../../SECURITY.md).

## Related Packages

| Package                         | Description                                                     |
| ------------------------------- | --------------------------------------------------------------- |
| [Schema](../schema)             | Type-safe schema definitions, composition, and SQL compilation. |
| [Ingestion](../ingestion)       | Transform raw consumption into billable usage events.           |
| [State Machines](../machines)   | Financial resource lifecycle and transition rules.              |
| [Shared](../shared)             | Common contracts, monetary utilities, and resource types.       |
| [Redis](../redis)               | Redis adapters and caching infrastructure.                      |
| [Webhooks](../webhooks)         | Webhook signing, verification, and event deduplication.         |
| [Email](../email)               | Provider-agnostic transactional email delivery.                 |
| [Logger](../logger)             | Structured logging and contextual event records.                |
| [Errors](../errors)             | Shared error codes and structured error contracts.              |
| [Billing Core](../billing-core) | Framework-independent billing interface behavior.               |
| [UI](../ui)                     | Accessible interface primitives.                                |
| [React](../react)               | Billing components for React.                                   |
| [Vue](../vue)                   | Billing components for Vue.                                     |
| [Svelte](../svelte)             | Billing components for Svelte.                                  |
| [Nuxt](../nuxt)                 | Native Nuxt integration.                                        |
| [CLI](../cli)                   | Development and operational tooling.                            |
| [Sandbox](../sandbox)           | Local payment network simulation.                               |
| [Studio](../studio)             | Inspection and administration of billing infrastructure.        |
| [MCP](../mcp)                   | Agent-accessible documentation and billing tools.               |

## Documentation

- [Introduction](https://senly.dev/docs/introduction)
- [Getting Started](https://senly.dev/docs)
- [Manual Setup](https://senly.dev/docs/manual-setup)
- [Configuration](https://senly.dev/docs/configuration)
- [API Reference](https://senly.dev/docs/api)
- [Payments](https://senly.dev/docs/payments)
- [Subscriptions](https://senly.dev/docs/subscriptions)
- [Invoices](https://senly.dev/docs/invoices)
- [Metering](https://senly.dev/docs/metering)
- [Plugins](https://senly.dev/docs/plugins)
- [Money and Currencies](https://senly.dev/docs/concepts/money)
- [Agentic Commerce](https://senly.dev/docs/agents)

## Contributing

Senly Core is free and open-source software.

Contributions to the billing engine, payment integrations,
resource contracts, extension mechanisms, testing, and
documentation are welcome.

Follow the [contributing guide](../../CONTRIBUTING.md)
to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
