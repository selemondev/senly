<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly React</h1>

<p align="center">
  Render pricing tables, checkout screens, customer portals, invoices, and usage charts in React applications.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/ui/react"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/react">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Quick start

React billing components require React 18.2 or later.

| Package manager | Install                          |
| --------------- | -------------------------------- |
| `npm`           | `npm install @senlys/react@next` |
| `pnpm`          | `pnpm add @senlys/react@next`    |
| `Yarn`          | `yarn add @senlys/react@next`    |
| `Bun`           | `bun add @senlys/react@next`     |

## Render a pricing table

Import the stylesheet once at startup, then render `PricingTable` with plans and a selection callback.

```tsx
"use client";

import { PricingTable } from "@senlys/react";

import "@senlys/react/styles.css";

const plans = [
	{
		id: "starter-usd",
		name: "Starter (USD)",
		price: { monthly: "USD 15 / month", yearly: "USD 150 / year" },
		features: ["Usage reports", "Team access"],
	},
	{
		id: "pro-kes",
		name: "Pro (KES)",
		price: { monthly: "KES 1,500 / month", yearly: "KES 15,000 / year" },
		features: ["Usage reports", "Team access"],
	},
];

export function Plans() {
	return (
		<PricingTable
			plans={plans}
			onSelect={(id, interval) => console.log(id, interval)}
		/>
	);
}
```

Selecting a tier passes the plan ID and billing interval. Send only those two values to a server checkout route. Make sure that the server resolves plan prices before creating a checkout session.

## Billing components

| Component        | Guide                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------- |
| `PricingTable`   | [Plan selection and billing intervals](https://beta.senly.dev/docs/ui/pricing-table)         |
| `Checkout`       | [Checkout sessions and payment methods](https://beta.senly.dev/docs/ui/checkout)             |
| `CustomerPortal` | [Customer billing details and subscriptions](https://beta.senly.dev/docs/ui/customer-portal) |
| `UsageChart`     | [Usage meters and events](https://beta.senly.dev/docs/metering)                              |

## Documentation

- [React setup](https://beta.senly.dev/docs/ui/react)
- [Stylesheets](https://beta.senly.dev/docs/ui/styles)
- [Server rendering](https://beta.senly.dev/docs/ui/server-rendering)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/react/LICENSE). © 2026 Senly.
