<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Core</h1>

<p align="center">
  Embed a TypeScript billing server for checkout, subscriptions, usage metering, and invoices inside an application.
</p>

<p align="center">
  <a href="https://senly.dev/docs/manual-setup"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/senly">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

Core exports `createSenly` to build a versioned `billing` instance with checkout sessions, subscriptions, invoices, and a Fetch API request handler. Set payment provider credentials in environment variables to activate mobile money and stablecoin providers instead of passing provider keys to `createSenly`.

## Requirements

| Requirement | Supported version or service          |
| ----------- | ------------------------------------- |
| Node.js     | `24` or later (or Bun)                |
| Database    | PostgreSQL (`pg`) or MySQL (`mysql2`) |
| Redis       | `ioredis` or Upstash Redis            |

## Install

| Package manager | Command                         |
| --------------- | ------------------------------- |
| npm             | `npm install @senlys/core@next` |
| pnpm            | `pnpm add @senlys/core@next`    |
| Yarn            | `yarn add @senlys/core@next`    |
| Bun             | `bun add @senlys/core@next`     |

## Serve billing requests

Every `createSenly` call requires an explicit supported API version such as `"2026-11-26"`. Senly rejects missing or unsupported versions at startup.

`src/billing.ts`

```ts
import { createSenly, type SenlyOptions } from "@senlys/core";

export function billingHandler(options: Omit<SenlyOptions, "version">) {
	const billing = createSenly({ ...options, version: "2026-11-26" });
	return billing.handler;
}
```

`billingHandler` returns the Fetch API handler to mount on an application route.

## Group per-currency amounts

Store every amount as an integer in minor units paired with its 3-letter ISO currency code. Senly treats `USDC` on EVM and Solana and `USDT` on Tron as `USD` one to one, and never converts between currencies or mixes totals across currencies.

`src/totals.ts`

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

`totalsByCurrency` returns `155000` `KES` minor units and `2000` `USD` minor units in separate entries without converting between currencies. Call `shared.addMoney` when adding two amounts that share one currency.

## Package entry points

| Import                 | Purpose                                           |
| ---------------------- | ------------------------------------------------- |
| `@senlys/core`         | Billing instance, HTTP handler, and money helpers |
| `@senlys/core/plugins` | Built-in plugins                                  |
| `@senlys/core/schemas` | Request and response schemas                      |
| `@senlys/core/errors`  | Typed API errors                                  |
| `@senlys/core/storage` | Storage adapters                                  |

## Documentation

- [Manual setup](https://senly.dev/docs/manual-setup)
- [Billing configuration](https://senly.dev/docs/configuration)
- [Money and currencies](https://senly.dev/docs/concepts/money)
- [Checkout](https://senly.dev/docs/checkout)
- [Subscriptions](https://senly.dev/docs/subscriptions)
- [Usage metering](https://senly.dev/docs/metering)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/senly/LICENSE). © 2026 Senly.
