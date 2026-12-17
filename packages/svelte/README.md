<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Svelte</h1>

<p align="center">
  Render pricing tables, checkout screens, customer portals, invoices, and usage charts in Svelte 5 applications.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/ui/svelte"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/svelte">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Quick start

Svelte billing components require Svelte 5.57 or later.

| Package manager | Install                           |
| --------------- | --------------------------------- |
| `npm`           | `npm install @senlys/svelte@next` |
| `pnpm`          | `pnpm add @senlys/svelte@next`    |
| `Yarn`          | `yarn add @senlys/svelte@next`    |
| `Bun`           | `bun add @senlys/svelte@next`     |

## Handle plan selection

Render `PricingTable` and store the chosen plan ID and interval in reactive state.

```svelte
<script lang="ts">
	import { PricingTable } from "@senlys/svelte";
	import "@senlys/svelte/styles.css";

	let selection = $state("");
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

	function select(id: string, interval: string) {
		selection = id + " · " + interval;
	}
</script>

<PricingTable {plans} onSelect={select} />
<p aria-live="polite">{selection}</p>
```

Picking a tier updates the active selection. Pass only the plan ID and billing interval to a server checkout endpoint. Import the stylesheet once in the root layout, and make sure that the server resolves plan prices before creating a checkout session.

## Billing components

| Component        | Guide                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------- |
| `PricingTable`   | [Plan selection and billing intervals](https://beta.senly.dev/docs/ui/pricing-table)         |
| `Checkout`       | [Checkout sessions and payment methods](https://beta.senly.dev/docs/ui/checkout)             |
| `CustomerPortal` | [Customer billing details and subscriptions](https://beta.senly.dev/docs/ui/customer-portal) |
| `UsageChart`     | [Usage meters and events](https://beta.senly.dev/docs/metering)                              |

## Documentation

- [Svelte setup](https://beta.senly.dev/docs/ui/svelte)
- [Stylesheets](https://beta.senly.dev/docs/ui/styles)
- [Server rendering](https://beta.senly.dev/docs/ui/server-rendering)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/svelte/LICENSE). © 2026 Senly.
