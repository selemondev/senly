<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Nuxt</h1>

<p align="center">
  Add Senly billing routes, hosted checkout and customer portal pages, and Vue billing components to Nuxt 4.7+ applications.
</p>

<p align="center">
  <a href="https://senly.dev/docs/frameworks/nuxt"><strong>Documentation</strong></a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/nuxt">Source</a> ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Requirements

| Requirement | Supported version                        |
| ----------- | ---------------------------------------- |
| Node.js     | `24` or later                            |
| Nuxt        | `^4.7.0`                                 |
| PostgreSQL  | Required through `DATABASE_URL`          |
| Redis       | Standalone `ioredis` through `REDIS_URL` |

For MySQL, Upstash Redis, or Nuxt versions earlier than `4.7`, follow the manual setup in the [Nuxt guide](https://senly.dev/docs/frameworks/nuxt#manual-setup).

## Quick start

Install Senly Nuxt in a Nuxt 4.7 or later project.

| Package manager | Command                         |
| --------------- | ------------------------------- |
| npm             | `npm install @senlys/nuxt@next` |
| pnpm            | `pnpm add @senlys/nuxt@next`    |
| Yarn            | `yarn add @senlys/nuxt@next`    |
| Bun             | `bun add @senlys/nuxt@next`     |

## Configure billing

Create `billing.ts` at the project root with `defineSenlyConfig` and pin a supported API version such as `"2026-11-26"`. Startup stops when `version` is missing or unsupported.

`billing.ts`

```ts
import { defineSenlyConfig } from "@senlys/nuxt/config";

export default defineSenlyConfig({
	version: "2026-11-26",
	appName: "Acme",
	basePath: "/api/billing",
	database: "postgres",
	trustSocketAddress: true,
	testClocks: process.env.NODE_ENV === "development",
});
```

Register the module in `nuxt.config.ts`. Do not place `SENLY_SECRET`, `DATABASE_URL`, `REDIS_URL`, or payment provider credentials in `nuxt.config.ts`. Nuxt evaluates `nuxt.config.ts` at build time and can expose values in build output.

`nuxt.config.ts`

```ts
export default defineNuxtConfig({
	modules: ["@senlys/nuxt"],
});
```

Set the required environment variables in `.env`. Replace the `SENLY_SECRET` placeholder with a freshly generated 32-byte hexadecimal secret (`64` hex characters).

`.env`

```bash
DATABASE_URL=postgres://localhost:5432/app
REDIS_URL=redis://localhost:6379
SENLY_SECRET=replace-with-generated-32-byte-hex-secret
SENLY_URL=http://localhost:3000
```

Apply the billing database tables with the CLI before starting the server.

| Package manager | Command                             |
| --------------- | ----------------------------------- |
| npm             | `npx @senlys/cli@next migrate`      |
| pnpm            | `pnpm dlx @senlys/cli@next migrate` |
| Yarn            | `yarn dlx @senlys/cli@next migrate` |
| Bun             | `bunx @senlys/cli@next migrate`     |

When Nuxt starts, the module mounts `/api/billing/**`, registers `/checkout/:token` and `/portal/:token` pages, and auto-imports nine Vue components (`SenlyCheckout`, `SenlyCustomerPortal`, `SenlyPrepaidCredits`, `SenlyUsageChart`, `SenlyUsageSummary`, `SenlyUsageMeters`, `SenlyUsageEvents`, `SenlyUsageAlerts`, and `SenlyUsageBreakdown`). Make sure that `app.vue` renders `<NuxtPage />` to display the hosted pages. Disable hosted pages through `senly.pages` in `nuxt.config.ts` (`false`, `{ checkout: false }`, or `{ portal: false }`).

If a custom `basePath` is configured, use the exact same path in both `billing.ts` and `nuxt.config.ts`. If a custom `redisMount` is configured, connect it to a single standalone `ioredis` instance without `keyPrefix`.

## Call Senly from server routes

Before calling this helper from a server route, authenticate the active user session, resolve the authorized `customerId` for that user, and look up the stored `priceId` on the server. Generate a stable `attemptId` per checkout attempt and reuse the same `attemptId` when retrying the request.

`server/utils/checkout.ts`

```ts
type CreateCheckoutInput = {
	customerId: string;
	priceId: string;
	attemptId: string;
};

export async function createCheckoutUrl({
	customerId,
	priceId,
	attemptId,
}: CreateCheckoutInput): Promise<string> {
	const baseURL = process.env.SENLY_URL;
	if (!baseURL) {
		throw new Error("SENLY_URL is required");
	}
	const billing = useSenly();
	const session = await billing.checkout.sessions.create(
		{
			mode: "SUBSCRIPTION",
			customer_id: customerId,
			line_items: [{ price_id: priceId, quantity: 1 }],
			success_url: "/welcome",
			cancel_url: "/pricing",
			checkout: { base_url: baseURL },
		},
		{ idempotencyKey: `checkout-${customerId}-${priceId}-${attemptId}` },
	);
	if (session.url === null) {
		throw new Error("Checkout session did not return a URL.");
	}
	return session.url;
}
```

The helper returns the hosted checkout URL on success and throws an error if `session.url` is `null`. A repeated `attemptId` with the same `customerId` and `priceId` reuses the same idempotency key. When a customer opens the URL, the hosted checkout page displays totals in the chosen currency.

## Package entry points

| Entry point           | Exports                                                                                                                                       |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `@senlys/nuxt`        | Nuxt 4.7+ module, `/api/billing/**` handler, `useSenly()`, `Senly`-prefixed Vue components, and `/checkout/:token` and `/portal/:token` pages |
| `@senlys/nuxt/config` | `defineSenlyConfig`, `SenlyConfig`, and `SenlyDefinition` for root `billing.ts`                                                               |

## Documentation

- [Nuxt guide](https://senly.dev/docs/frameworks/nuxt)
- [Checkout sessions](https://senly.dev/docs/checkout)
- [Vue billing components](https://senly.dev/docs/ui/vue)
- [Redis setup](https://senly.dev/docs/redis)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/nuxt/LICENSE). © 2026 Senly.
