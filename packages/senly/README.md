<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Core</h1>

<p align="center">
  Add checkout, subscriptions, and usage billing to TypeScript apps.
</p>

<p align="center">
  <a href="https://senly.dev/docs/manual-setup">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/senly">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Core is the billing library for Senly. Use it to accept payments, send invoices, and charge customers for what they use.

## Features

- **[Checkout sessions](https://senly.dev/docs/checkout)** · Create a checkout session for a one-time purchase or a subscription.
- **[Subscriptions](https://senly.dev/docs/subscriptions)** · Bill customers each month or year and send renewal invoices.
- **[Usage metering](https://senly.dev/docs/metering)** · Record usage events, such as API calls, and bill for the total.
- **[Per-currency totals](https://senly.dev/docs/concepts/money)** · Keep amounts in minor units and calculate a separate total for each currency.

## Getting Started

Use Node.js 24 or later, or Bun. Connect to PostgreSQL or MySQL and provide a Redis connection.

```sh
npm install @senlys/core@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/core@next`
- Yarn · `yarn add @senlys/core@next`
- Bun · `bun add @senlys/core@next`

</details>

Set a supported API version in `createSenly` and keep payment credentials in environment variables. Follow the [manual setup guide](https://senly.dev/docs/manual-setup) to connect the billing route.

<details>
<summary>Serve billing requests</summary>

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

</details>

<details>
<summary>Group per-currency amounts</summary>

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

</details>

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
