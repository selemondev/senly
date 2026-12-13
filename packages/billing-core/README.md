<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Billing Core</h1>

<p align="center">
  Private workspace package with framework-independent checkout logic, price formatting, and labels for React, Vue, and Svelte.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/ui/pricing-table"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/billing-core">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

This private workspace package is bundled into the public React, Vue, and Svelte packages and is not published to npm.

## Detect yearly pricing

Inspect whether any plan includes a yearly price with `hasYearlyPricing`.

```ts
import { hasYearlyPricing } from "@senly/billing-core";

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
console.log(hasYearlyPricing(plans));
```

The helper returns `true` when any plan includes yearly pricing and `false` otherwise. Use the boolean to show or hide an interval toggle. Keep DOM rendering, state, and events inside the framework packages.

## Source files

- [`checkout-client.ts`](./src/checkout-client.ts)
- [`pricing-table.ts`](./src/pricing-table.ts)
- [`customer-portal.ts`](./src/customer-portal.ts)
- [`format.ts`](./src/format.ts)

## Documentation

- [Checkout](https://beta.senly.dev/docs/ui/checkout)
- [Pricing tables](https://beta.senly.dev/docs/ui/pricing-table)
- [Customer portal](https://beta.senly.dev/docs/ui/customer-portal)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/billing-core/LICENSE). © 2026 Senly.
