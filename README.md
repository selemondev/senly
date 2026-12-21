<p align="center">
  <a href="https://beta.senly.dev"><img src="apps/docs/public/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly</h1>

<p align="center">
  Open-source billing infrastructure for the modern era
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs"><strong>Documentation</strong></a>
  ·
  <a href="https://beta.senly.dev/ui">UI</a>
  ·
  <a href="https://beta.senly.dev/schema">Schema</a>
  ·
  <a href="https://beta.senly.dev/studio">Studio</a>
  ·
  <a href="https://beta.senly.dev/cli">CLI</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

Senly is an open-source billing framework that lives inside TypeScript applications and stores every record in PostgreSQL or MySQL. It charges zero revenue fees and accepts mobile money, stablecoins (`USDC` on EVM and Solana, `USDT` on Tron), and HTTP payments (`x402`).

Every amount stays an integer in minor units paired with its currency code, and Senly never converts currencies or fetches exchange rates. Payment providers activate only from environment variables, and `createSenly` never accepts keys, secrets, or credentials in code. A built-in simulator tests checkout, renewals, invoices, and webhooks locally without a live provider account.

## Building blocks

The framework combines seven parts inside one TypeScript codebase:

- Core adds products, prices, checkout, payment links, subscriptions, usage metering, invoices, refunds, entitlements (access rules granted after payment), webhooks, plugins, and AI agent orders.
- UI renders checkout, pricing tables, customer portals, invoices, and usage charts for React, Vue, and Svelte, alongside accessible interface primitives.
- Schema defines portable PostgreSQL and MySQL tables, inspects live databases, and generates SQL migrations.
- Studio opens a local dashboard for customers, subscriptions, invoices, webhooks, test clocks, background jobs, and the API Reference.
- The CLI initializes projects, inspects configuration, applies database migrations, triggers local payments, and forwards webhooks.
- Sandbox simulates Daraja mobile payments, `USDC` transfers on EVM and Solana, and `USDT` transfers on Tron locally.
- MCP exposes documentation search, API discovery, error lookup, and policy-gated billing tools for code editors.

## Quick start

Senly requires Node.js 24 or later (or Bun), PostgreSQL or MySQL, and Redis (`ioredis` or Upstash). Deno is not supported. Local testing requires no live payment provider account.

Initialize billing from a project root or an empty folder:

| Package manager | Command                          |
| --------------- | -------------------------------- |
| `npm`           | `npx @senlys/cli@next init`      |
| `pnpm`          | `pnpm dlx @senlys/cli@next init` |
| `Yarn`          | `yarn dlx @senlys/cli@next init` |
| `Bun`           | `bunx @senlys/cli@next init`     |

`init` creates `src/billing.ts`, mounts `/api/billing`, writes local environment variables to `.env`, and applies the database tables.

Before simulating M-PESA `invoice.paid`, check [Configure Local Email](https://beta.senly.dev/docs#configure-local-email) and start your dev server with `NODE_ENV=development`. In a second terminal, trigger the event with sandbox number `254708000001`.

| Package manager | Command                                                                                                    |
| --------------- | ---------------------------------------------------------------------------------------------------------- |
| `npm`           | `NODE_ENV=development npx @senlys/cli@next trigger invoice.paid --network mpesa --phone 254708000001`      |
| `pnpm`          | `NODE_ENV=development pnpm dlx @senlys/cli@next trigger invoice.paid --network mpesa --phone 254708000001` |
| `Yarn`          | `NODE_ENV=development yarn dlx @senlys/cli@next trigger invoice.paid --network mpesa --phone 254708000001` |
| `Bun`           | `NODE_ENV=development bunx @senlys/cli@next trigger invoice.paid --network mpesa --phone 254708000001`     |

The command marks the first invoice `PAID`, emits `invoice.paid`, and advances the test clock past renewal, leaving the renewal invoice `OPEN` awaiting payment.

Inspect configuration with `doctor` and open Studio during development:

| Package manager | Command                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| `npm`           | `npx @senlys/cli@next doctor && NODE_ENV=development npx @senlys/studio@next ./src/billing.ts`           |
| `pnpm`          | `pnpm dlx @senlys/cli@next doctor && NODE_ENV=development pnpm dlx @senlys/studio@next ./src/billing.ts` |
| `Yarn`          | `yarn dlx @senlys/cli@next doctor && NODE_ENV=development yarn dlx @senlys/studio@next ./src/billing.ts` |
| `Bun`           | `bunx @senlys/cli@next doctor && NODE_ENV=development bunx @senlys/studio@next ./src/billing.ts`         |

Every `createSenly` call requires an explicit supported API version such as `"2026-11-26"`. Senly rejects missing or unsupported versions at startup.

`src/billing.ts`

```ts
import { createSenly } from "@senlys/core";
import { betterAuth } from "@senlys/core/plugins";
import { ioRedisAdapter } from "@senlys/redis/ioredis-adapter";

import { auth } from "./auth";
import { pool, redis } from "./db";

export const billing = createSenly({
	version: "2026-11-26",
	appName: "Acme",
	trustedIpHeaders: ["x-forwarded-for"],
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	plugins: [betterAuth({ auth })],
});
```

Create a checkout session on the server with an idempotency key (a unique string that prevents duplicate writes). Redirect the buyer to `checkout.url`.

`src/checkout.ts`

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
			line_items: [{ price_id: priceId, quantity: 1 }],
			success_url: "/welcome",
			cancel_url: "/pricing",
		},
		{ idempotencyKey: `checkout-${customerId}-${priceId}-${attemptId}` },
	);
	return checkout.url;
}
```

## Payment rails

Applications can activate one payment rail or combine mobile money, stablecoins, and `x402` in the same deployment. Totals, limits, balances, and caps stay separate per currency.

| Payment rail    | Activation               | Currencies and networks                                            | Guide                                                                                                                                                     |
| --------------- | ------------------------ | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local simulator | Automatic in development | Daraja mobile money, `USDC` on EVM and Solana, `USDT` on Tron      | [Sandbox](https://beta.senly.dev/docs/sandbox)                                                                                                            |
| Mobile money    | Environment variables    | `KES` phone prompt checkout, callbacks, and payouts                | [Payments](https://beta.senly.dev/docs/payments)                                                                                                          |
| Stablecoins     | Environment variables    | `USDC` on EVM and Solana, `USDT` on Tron, recorded as `USD` at 1:1 | [EVM](https://beta.senly.dev/docs/payments/evm), [Solana](https://beta.senly.dev/docs/payments/solana), [Tron](https://beta.senly.dev/docs/payments/tron) |
| HTTP payments   | Environment variables    | `x402` paywalled HTTP routes and machine-to-machine payments       | [x402](https://beta.senly.dev/docs/x402)                                                                                                                  |

## Packages

Install public Senly packages with the `next` tag during beta.

| Package                                   | Purpose                                                                   | Docs                                                      |
| ----------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------- |
| [`@senlys/core`](packages/senly)          | Billing server, HTTP handler, plugins, and money helpers                  | [Manual setup](https://beta.senly.dev/docs/manual-setup)  |
| [`@senlys/cli`](packages/cli)             | Project initialization, migrations, local payments, and diagnostics       | [CLI](https://beta.senly.dev/docs/cli)                    |
| [`@senlys/studio`](packages/studio)       | Local browser dashboard for billing records and test flows                | [Studio](https://beta.senly.dev/docs/studio)              |
| [`@senlys/schema`](packages/schema)       | Portable PostgreSQL and MySQL table definitions and SQL generation        | [Schema](https://beta.senly.dev/docs/schema)              |
| [`@senlys/react`](packages/react)         | Billing screens for React 18.2+ applications                              | [React](https://beta.senly.dev/docs/ui/react)             |
| [`@senlys/vue`](packages/vue)             | Billing screens for Vue 3.5+ applications                                 | [Vue](https://beta.senly.dev/docs/ui/vue)                 |
| [`@senlys/svelte`](packages/svelte)       | Billing screens for Svelte 5.57+ applications                             | [Svelte](https://beta.senly.dev/docs/ui/svelte)           |
| [`@senlys/ui`](packages/ui)               | Accessible interface primitives for React, Vue, and Svelte                | [Senly UI](https://beta.senly.dev/docs/senly-ui)          |
| [`@senlys/sandbox`](packages/sandbox)     | Local payment simulator for Daraja, EVM, Solana, and Tron                 | [Sandbox](https://beta.senly.dev/docs/sandbox)            |
| [`@senlys/mcp`](packages/mcp)             | Model Context Protocol server for code editors                            | [MCP](https://beta.senly.dev/docs/mcp)                    |
| [`@senlys/webhooks`](packages/webhooks)   | Webhook payload signing, signature verification, and deduplication        | [Webhooks](https://beta.senly.dev/docs/webhooks)          |
| [`@senlys/email`](packages/email)         | Transactional email adapters for six mail providers                       | [Email](https://beta.senly.dev/docs/email)                |
| [`@senlys/ingestion`](packages/ingestion) | Usage event ingestion for LLM tokens, S3, OpenTelemetry, timers, and MQTT | [Ingestion](https://beta.senly.dev/docs/ingestion)        |
| [`@senlys/redis`](packages/redis)         | Cache adapters for `ioredis` and Upstash Redis                            | [Redis](https://beta.senly.dev/docs/redis)                |
| [`@senlys/logger`](packages/logger)       | Structured application logging with secret redaction and drains           | [Logging](https://beta.senly.dev/docs/logging-and-errors) |

## Frameworks and integrations

Senly mounts on 15 TypeScript frameworks and runtimes:

- Full-stack frameworks: Next.js, Nuxt, SvelteKit, Astro, TanStack Start, React Router, Remix, SolidStart, and Waku.
- Server frameworks and runtimes: Hono, Elysia, Express, Nitro, Node.js, and Bun.
- Databases: PostgreSQL and MySQL through Kysely, Drizzle, or driver pools.
- Redis: Local Redis with `ioredis`, or Upstash Redis paired with a TCP queue connection.
- Email adapters: Resend, Postmark, SendGrid, Amazon SES, MailerSend, and Nodemailer, plus custom email writers for templates such as [Mailemon](https://mailemon.senly.dev/).
- Plugins and benefits: Better Auth sign-in, GitHub, Discord, Slack, Cloudflare Tunnel, feature flags, prepaid credits, license keys, and file downloads.

## Documentation

Read the full documentation at [beta.senly.dev/docs](https://beta.senly.dev/docs).

| Guide                                                     | Topics                                                                       |
| --------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [Introduction](https://beta.senly.dev/docs/introduction)  | Embedded billing model, database ownership, and core modules                 |
| [Quickstart](https://beta.senly.dev/docs)                 | Project setup, local payment simulation, and Studio inspection               |
| [Payment providers](https://beta.senly.dev/docs/payments) | Environment variables for mobile money, stablecoins, and `x402`              |
| [Billing components](https://beta.senly.dev/docs/ui)      | Checkout, pricing table, customer portal, invoice, and usage components      |
| [Schema](https://beta.senly.dev/docs/schema/quickstart)   | Portable table definitions and SQL migrations for PostgreSQL and MySQL       |
| [Studio](https://beta.senly.dev/docs/studio)              | Local dashboard for billing records, webhooks, and test clocks               |
| [CLI](https://beta.senly.dev/docs/cli)                    | Commands for initialization, migrations, local payments, and diagnostics     |
| [Sandbox](https://beta.senly.dev/docs/sandbox)            | Local simulation for Daraja, EVM, Solana, and Tron                           |
| [MCP](https://beta.senly.dev/docs/mcp)                    | Documentation search, API discovery, and policy-gated editor tools           |
| [Agentic commerce](https://beta.senly.dev/docs/agents)    | AI agent identities, per-currency spend limits, approvals, and `x402` routes |
| [API Reference](https://beta.senly.dev/docs/api)          | HTTP endpoints, resource objects, and webhook events                         |

## Development

This monorepo uses Bun workspaces (`bun@1.4.3` or later) and Node.js 24 or later.

```bash
bun install
bun run build       # build packages and documentation
bun run docs        # start local documentation server
bun run check       # type-check workspaces
bun run lint        # lint code and metadata
bun run fmt:check   # inspect formatting with oxfmt
bun run test        # execute workspace tests
```

Commit messages follow Conventional Commits.

## Community

Ask questions and share ideas in [GitHub Discussions](https://github.com/selemondev/senly/discussions). Report bugs and request features in [GitHub Issues](https://github.com/selemondev/senly/issues).

## Security

Do not open a public issue for a security vulnerability. Public issues expose affected applications before a fix ships. Report vulnerabilities privately through [GitHub Security Advisories](https://github.com/selemondev/senly/security/advisories/new) with reproduction steps and the affected packages.

## License

Senly is open-source software under the [MIT license](packages/senly/LICENSE). © 2026 Senly.
