<p align="center">
  <a href="https://senly.dev"><img src="apps/docs/public/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly</h1>

<p align="center">
  Senly is an open-source TypeScript billing framework for checkout, subscriptions, invoices, and usage metering with PostgreSQL or MySQL.
</p>

<p align="center">
  <a href="https://senly.dev/docs"><strong>Documentation</strong></a>
  ·
  <a href="https://senly.dev/ui">UI</a>
  ·
  <a href="https://senly.dev/schema">Schema</a>
  ·
  <a href="https://senly.dev/studio">Studio</a>
  ·
  <a href="https://senly.dev/cli">CLI</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

Senly accepts mobile money, stablecoins, and `x402` HTTP payments. Every amount stays an integer in minor units paired with its 3-letter ISO currency code.

## Requirements

| Requirement | Supported version or service |
| ----------- | ---------------------------- |
| Node.js     | `24` or later (or Bun)       |
| Database    | PostgreSQL or MySQL          |
| Redis       | `ioredis` or Upstash Redis   |

Local testing requires no live payment provider account.

## Initialize a new project

For a new project, initialize Senly from an interactive terminal and choose the project folder and framework in the prompts.

| Package manager | Command                          |
| --------------- | -------------------------------- |
| npm             | `npx @senlys/cli@next init`      |
| pnpm            | `pnpm dlx @senlys/cli@next init` |
| Yarn            | `yarn dlx @senlys/cli@next init` |
| Bun             | `bunx @senlys/cli@next init`     |

Generated file paths depend on the chosen framework, and the rest of this README follows the TypeScript Hono output. For TypeScript Hono, the command creates `src/billing.ts`, mounts `/api/billing`, and writes `DATABASE_URL` and `REDIS_URL` to `.env`. The command creates database tables only if `DATABASE_URL` is set and migrations are accepted.

## Preview setup in an existing app

If adding Senly to an existing application directory that contains `package.json`, preview planned installs and file edits before modifying the workspace.

| Package manager | Command                                                 |
| --------------- | ------------------------------------------------------- |
| npm             | `npx @senlys/cli@next init --dry-run --no-migrate`      |
| pnpm            | `pnpm dlx @senlys/cli@next init --dry-run --no-migrate` |
| Yarn            | `yarn dlx @senlys/cli@next init --dry-run --no-migrate` |
| Bun             | `bunx @senlys/cli@next init --dry-run --no-migrate`     |

The dry run prints planned package installs and file changes without editing files or applying migrations. With `DATABASE_URL` set, remove both `--dry-run` and `--no-migrate` from the command above in the same application to install packages, write files, and apply migrations. Read the [`init` command reference](https://senly.dev/docs/cli/init) for all flags and supported databases.

## Configure versioned billing

Keep the generated `billing` export in `src/billing.ts` intact for Studio and application routes. Every `createSenly` call requires a supported API version such as `"2026-11-26"`, and Senly rejects missing or unsupported versions at startup. Follow [Manual Setup](https://senly.dev/docs/manual-setup) to configure `src/billing.ts` manually.

## Create a server checkout

Create a checkout session on the server with a customer ID from the server session, an approved server price ID, and a unique idempotency key. The caller redirects the customer only after `startCheckout` returns a checkout URL.

`src/checkout.ts`

```ts
import { billing } from "./billing";

export async function startCheckout(
	trustedCustomerId: string,
	authorizedPriceId: string,
	attemptId: string,
) {
	const checkout = await billing.checkout.sessions.create(
		{
			mode: "SUBSCRIPTION",
			customer_id: trustedCustomerId,
			line_items: [{ price_id: authorizedPriceId, quantity: 1 }],
			success_url: "/welcome",
			cancel_url: "/pricing",
		},
		{
			idempotencyKey: `checkout-${trustedCustomerId}-${authorizedPriceId}-${attemptId}`,
		},
	);
	if (checkout.url === null) {
		throw new Error("Checkout session did not return a URL.");
	}
	return checkout.url;
}
```

`startCheckout` returns the hosted checkout URL on success and throws an error if `checkout.url` is `null`. For a retry of the exact same request, reuse the same idempotency key.

## Simulate a first payment

### M-PESA subscription invoice

Set `testClocks: true` in `createSenly` in development only. Follow [Configure Local Email](https://senly.dev/docs#configure-local-email) and start the local development server with `NODE_ENV=development`. In a second terminal, trigger M-PESA `invoice.paid` with sandbox number `254708000001`.

| Package manager | Command                                                                                                    |
| --------------- | ---------------------------------------------------------------------------------------------------------- |
| npm             | `NODE_ENV=development npx @senlys/cli@next trigger invoice.paid --network mpesa --phone 254708000001`      |
| pnpm            | `NODE_ENV=development pnpm dlx @senlys/cli@next trigger invoice.paid --network mpesa --phone 254708000001` |
| Yarn            | `NODE_ENV=development yarn dlx @senlys/cli@next trigger invoice.paid --network mpesa --phone 254708000001` |
| Bun             | `NODE_ENV=development bunx @senlys/cli@next trigger invoice.paid --network mpesa --phone 254708000001`     |

The command marks the first invoice `PAID`, emits `invoice.paid`, advances the test clock past renewal, and leaves the renewal invoice `OPEN` for the next payment.

### Stablecoin payment intent

Set `testClocks: true` in `createSenly` in development only and start the local application with `NODE_ENV=development`. In a second terminal, trigger `payment_intent.succeeded` with `--currency USD` and omit `--phone`.

| Package manager | Command                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------ |
| npm             | `NODE_ENV=development npx @senlys/cli@next trigger payment_intent.succeeded --currency USD`      |
| pnpm            | `NODE_ENV=development pnpm dlx @senlys/cli@next trigger payment_intent.succeeded --currency USD` |
| Yarn            | `NODE_ENV=development yarn dlx @senlys/cli@next trigger payment_intent.succeeded --currency USD` |
| Bun             | `NODE_ENV=development bunx @senlys/cli@next trigger payment_intent.succeeded --currency USD`     |

The CLI selects the first active or simulated `USD` payment option, confirms the payment intent, and waits for `payment_intent.succeeded`.

## Inspect configuration and records

Inspect local configuration with `doctor`, and start Studio in read-only mode once `init` generates the required `src/billing.ts` file.

| Package manager | Command                                                                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| npm             | `npx @senlys/cli@next doctor && NODE_ENV=development npx @senlys/studio@next --instance ./src/billing.ts --read-only --no-open`           |
| pnpm            | `pnpm dlx @senlys/cli@next doctor && NODE_ENV=development pnpm dlx @senlys/studio@next --instance ./src/billing.ts --read-only --no-open` |
| Yarn            | `yarn dlx @senlys/cli@next doctor && NODE_ENV=development yarn dlx @senlys/studio@next --instance ./src/billing.ts --read-only --no-open` |
| Bun             | `bunx @senlys/cli@next doctor && NODE_ENV=development bunx @senlys/studio@next --instance ./src/billing.ts --read-only --no-open`         |

`doctor` reports database, Redis, and payment rail checks. Studio prints a local URL without opening a browser tab and restricts the session to read-only inspection.

## Payment rails

Applications can activate one payment rail or combine mobile money, stablecoins, and `x402` in the same deployment. Totals, limits, balances, and caps stay separate per currency.

| Payment rail    | Activation               | Currencies and networks                                                | Guide                                                                                                                                      |
| --------------- | ------------------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Local simulator | Automatic in development | Daraja mobile money, `USDC` on EVM and Solana, `USDT` on Tron          | [Sandbox](https://senly.dev/docs/sandbox)                                                                                                  |
| Mobile money    | Environment variables    | `KES` phone prompt checkout, callbacks, and payouts                    | [Payments](https://senly.dev/docs/payments)                                                                                                |
| Stablecoins     | Environment variables    | `USDC` on EVM and Solana, `USDT` on Tron, recorded as `USD` one to one | [EVM](https://senly.dev/docs/payments/evm), [Solana](https://senly.dev/docs/payments/solana), [Tron](https://senly.dev/docs/payments/tron) |
| HTTP payments   | Environment variables    | `x402` paywalled HTTP routes and machine-to-machine payments           | [x402](https://senly.dev/docs/x402)                                                                                                        |

## Packages

Install public Senly packages with the `next` tag during beta.

| Package                                   | Purpose                                                                   | Docs                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------- |
| [`@senlys/core`](packages/senly)          | Billing server, HTTP handler, plugins, and money helpers                  | [Manual setup](https://senly.dev/docs/manual-setup)  |
| [`@senlys/cli`](packages/cli)             | Project initialization, migrations, local payments, and diagnostics       | [CLI](https://senly.dev/docs/cli)                    |
| [`@senlys/studio`](packages/studio)       | Local browser dashboard for billing records and test flows                | [Studio](https://senly.dev/docs/studio)              |
| [`@senlys/schema`](packages/schema)       | Portable PostgreSQL and MySQL table definitions and SQL generation        | [Schema](https://senly.dev/docs/schema)              |
| [`@senlys/react`](packages/react)         | Billing screens for React 18.2+ applications                              | [React](https://senly.dev/docs/ui/react)             |
| [`@senlys/vue`](packages/vue)             | Billing screens for Vue 3.5+ applications                                 | [Vue](https://senly.dev/docs/ui/vue)                 |
| [`@senlys/svelte`](packages/svelte)       | Billing screens for Svelte 5.57+ applications                             | [Svelte](https://senly.dev/docs/ui/svelte)           |
| [`@senlys/nuxt`](packages/nuxt)           | Nuxt integration for Senly billing                                        | [Nuxt](https://senly.dev/docs/frameworks/nuxt)       |
| [`@senlys/ui`](packages/ui)               | Accessible interface primitives for React, Vue, and Svelte                | [Senly UI](https://senly.dev/docs/senly-ui)          |
| [`@senlys/sandbox`](packages/sandbox)     | Local payment simulator for Daraja, EVM, Solana, and Tron                 | [Sandbox](https://senly.dev/docs/sandbox)            |
| [`@senlys/mcp`](packages/mcp)             | Model Context Protocol server for code editors                            | [MCP](https://senly.dev/docs/mcp)                    |
| [`@senlys/webhooks`](packages/webhooks)   | Webhook payload signing, signature verification, and deduplication        | [Webhooks](https://senly.dev/docs/webhooks)          |
| [`@senlys/email`](packages/email)         | Transactional email adapters for six mail providers                       | [Email](https://senly.dev/docs/email)                |
| [`@senlys/ingestion`](packages/ingestion) | Usage event ingestion for LLM tokens, S3, OpenTelemetry, timers, and MQTT | [Ingestion](https://senly.dev/docs/ingestion)        |
| [`@senlys/redis`](packages/redis)         | Cache adapters for `ioredis` and Upstash Redis                            | [Redis](https://senly.dev/docs/redis)                |
| [`@senlys/logger`](packages/logger)       | Structured application logging with secret redaction and drains           | [Logging](https://senly.dev/docs/logging-and-errors) |

## Frameworks and integrations

Senly mounts on 15 TypeScript frameworks and runtimes.

| Category                       | Supported options                                                                                                                                           |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full-stack frameworks          | Next.js, Nuxt, SvelteKit, Astro, TanStack Start, React Router, Remix, SolidStart, and Waku                                                                  |
| Server frameworks and runtimes | Hono, Elysia, Express, Nitro, Node.js, and Bun                                                                                                              |
| Databases                      | PostgreSQL and MySQL through Kysely, Drizzle, or driver pools                                                                                               |
| Redis                          | Local Redis with `ioredis`, or Upstash Redis paired with a TCP queue connection                                                                             |
| Email adapters                 | Resend, Postmark, SendGrid, Amazon SES, MailerSend, and Nodemailer, plus custom email writers for templates such as [Mailemon](https://mailemon.senly.dev/) |
| Plugins and benefits           | Better Auth sign-in, GitHub, Discord, Slack, Cloudflare Tunnel, feature flags, prepaid credits, license keys, and file downloads                            |

## Documentation

Read the full documentation at [senly.dev/docs](https://senly.dev/docs).

| Guide                                                | Topics                                                                       |
| ---------------------------------------------------- | ---------------------------------------------------------------------------- |
| [Introduction](https://senly.dev/docs/introduction)  | Embedded billing model, database ownership, and core modules                 |
| [Quickstart](https://senly.dev/docs)                 | Project setup, local payment simulation, and Studio inspection               |
| [Payment providers](https://senly.dev/docs/payments) | Environment variables for mobile money, stablecoins, and `x402`              |
| [Billing components](https://senly.dev/docs/ui)      | Checkout, pricing table, customer portal, invoice, and usage components      |
| [Schema](https://senly.dev/docs/schema/quickstart)   | Portable table definitions and SQL migrations for PostgreSQL and MySQL       |
| [Studio](https://senly.dev/docs/studio)              | Local dashboard for billing records, webhooks, and test clocks               |
| [CLI](https://senly.dev/docs/cli)                    | Commands for initialization, migrations, local payments, and diagnostics     |
| [Sandbox](https://senly.dev/docs/sandbox)            | Local simulation for Daraja, EVM, Solana, and Tron                           |
| [MCP](https://senly.dev/docs/mcp)                    | Documentation search, API discovery, and policy-gated editor tools           |
| [Agentic commerce](https://senly.dev/docs/agents)    | AI agent identities, per-currency spend limits, approvals, and `x402` routes |
| [API Reference](https://senly.dev/docs/api)          | HTTP endpoints, resource objects, and webhook events                         |

## Development

This monorepo pins `bun@1.5.0` for workspace development and requires Node.js `24` or later. Install dependencies from the repository root with Bun, then invoke any root script defined in `package.json`.

| Script      | Purpose                              |
| ----------- | ------------------------------------ |
| `build`     | Build packages and documentation     |
| `docs`      | Start the local documentation server |
| `check`     | Type-check all workspaces            |
| `lint`      | Lint code and package metadata       |
| `fmt:check` | Inspect formatting with `oxfmt`      |
| `test`      | Execute workspace tests              |

Commit messages follow Conventional Commits.

## Community

Ask questions and share ideas in [GitHub Discussions](https://github.com/selemondev/senly/discussions). Report bugs and request features in [GitHub Issues](https://github.com/selemondev/senly/issues).

## Security

Do not open a public issue for a security vulnerability. Public issues expose affected applications before a fix ships. Report vulnerabilities privately through [GitHub Security Advisories](https://github.com/selemondev/senly/security/advisories/new) with reproduction steps and the affected packages.

## License

Senly is open-source software under the [MIT license](packages/senly/LICENSE). © 2026 Senly.
