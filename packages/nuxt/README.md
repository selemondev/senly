<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Nuxt</h1>

<p align="center">
  Add Senly billing routes, checkout and customer portal pages, and Vue billing components to Nuxt 4.7+ applications.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/frameworks/nuxt"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/nuxt">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Quick start

`@senlys/nuxt` requires Nuxt 4.7 or later on Node.js, PostgreSQL, and Redis (`ioredis`). Deno is not supported.

| Package manager | Install                         |
| --------------- | ------------------------------- |
| `npm`           | `npm install @senlys/nuxt@next` |
| `pnpm`          | `pnpm add @senlys/nuxt@next`    |
| `Yarn`          | `yarn add @senlys/nuxt@next`    |
| `Bun`           | `bun add @senlys/nuxt@next`     |

## Configure billing

Create `billing.ts` at the project root using `defineSenlyConfig` from `@senlys/nuxt/config`:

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

Register `@senlys/nuxt` in `nuxt.config.ts`. Do not put `SENLY_SECRET`, `DATABASE_URL`, `REDIS_URL`, or payment provider credentials in `nuxt.config.ts`. Nuxt evaluates that file at build time.

```ts
export default defineNuxtConfig({
	modules: ["@senlys/nuxt"],
	senly: {
		appName: "Acme",
	},
});
```

By default, the module mounts `/api/billing/**` and registers `/checkout/:token` and `/portal/:token` pages (`pages: false` disables both). It also registers `Senly`-prefixed Vue components from `@senlys/vue` and manages a Nitro Redis mount named `senly` from `REDIS_URL`. Senly requires standalone Redis access for atomic operations and BullMQ.

## Call Senly from server routes

Call the auto-imported `useSenly()` helper inside a Nuxt server route. This example leaves authentication and authorization checks to your application:

```ts
import { defineHandler, readBody } from "nuxt/server";

type CheckoutBody = { customerId: string; priceId: string; attemptId: string };

export default defineHandler(async (event) => {
	const { customerId, priceId, attemptId } =
		await readBody<CheckoutBody>(event);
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
	return { url: session.url };
});
```

Before you create a checkout session, authenticate the customer. Use the server session to authorize the customer ID and price. Do not accept `customerId` directly from the request body. A route that accepts `customerId` from the request body risks accepting arbitrary customer IDs.

## Package entry points

| Import                | Purpose                                                                      |
| --------------------- | ---------------------------------------------------------------------------- |
| `@senlys/nuxt`        | Nuxt 4.7+ module, server handler, `useSenly()`, components, and hosted pages |
| `@senlys/nuxt/config` | `defineSenlyConfig` for root `billing.ts`                                    |

## Documentation

- [Nuxt guide](https://beta.senly.dev/docs/frameworks/nuxt)
- [Checkout sessions](https://beta.senly.dev/docs/checkout)
- [Vue billing components](https://beta.senly.dev/docs/ui/vue)
- [Redis setup](https://beta.senly.dev/docs/redis)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/nuxt/LICENSE). © 2026 Senly.
