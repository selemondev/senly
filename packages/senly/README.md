<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Core</h1>

<p align="center">
  Embed a TypeScript billing server for checkout, subscriptions, usage metering, and invoices inside an application.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/manual-setup"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/senly">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Quick start

Core requires Node.js 24 or later (or Bun), PostgreSQL or MySQL, and Redis. Deno is not supported.

| Package manager | Install                         |
| --------------- | ------------------------------- |
| `npm`           | `npm install @senlys/core@next` |
| `pnpm`          | `pnpm add @senlys/core@next`    |
| `Yarn`          | `yarn add @senlys/core@next`    |
| `Bun`           | `bun add @senlys/core@next`     |

## Serve billing requests

Every `createSenly` call requires an explicit supported API version such as `"2026-11-26"`. Senly rejects missing or unsupported versions at startup. Payment providers activate only from environment variables, and `createSenly` never accepts secrets or credentials in code.

```ts
import { createSenly, type SenlyOptions } from "@senlys/core";

export function billingHandler(options: Omit<SenlyOptions, "version">) {
	const billing = createSenly({ ...options, version: "2026-11-26" });
	return billing.handler;
}
```

## Group per-currency amounts

Store every amount as an integer in minor units paired with its 3-letter ISO currency code. Senly treats `USDC` and `USDT` as `USD` at 1:1 and never converts between currencies.

```ts
import { shared } from "@senlys/core";

const totals = shared.totalsByCurrency([
	shared.money(150000, "KES"),
	shared.money(5000, "KES"),
	shared.money(1500, "USD"),
	shared.money(500, "USD"),
]);

const kesTotal = totals.get("KES");
const usdTotal = totals.get("USD");

if (kesTotal && usdTotal) {
	console.log(shared.formatMoney(kesTotal), shared.formatMoney(usdTotal));
}
```

The call returns `155000` `KES` minor units and `2000` `USD` minor units separately. Call `shared.addMoney` when adding two amounts in the same currency.

## Package entry points

| Import                 | Purpose                                           |
| ---------------------- | ------------------------------------------------- |
| `@senlys/core`         | Billing instance, HTTP handler, and money helpers |
| `@senlys/core/plugins` | Built-in plugins                                  |
| `@senlys/core/schemas` | Request and response schemas                      |
| `@senlys/core/errors`  | Typed API errors                                  |
| `@senlys/core/storage` | Storage adapters                                  |

## Documentation

- [Manual setup](https://beta.senly.dev/docs/manual-setup)
- [Billing configuration](https://beta.senly.dev/docs/configuration)
- [Money and currencies](https://beta.senly.dev/docs/concepts/money)
- [Checkout](https://beta.senly.dev/docs/checkout)
- [Subscriptions](https://beta.senly.dev/docs/subscriptions)
- [Usage metering](https://beta.senly.dev/docs/metering)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/senly/LICENSE). © 2026 Senly.
