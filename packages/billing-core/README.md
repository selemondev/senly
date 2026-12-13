<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Billing Core</h1>

<p align="center">
  Private package holding framework-independent checkout logic, price display helpers, and labels for React, Vue, and Svelte.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/ui/pricing-table"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/billing-core"><strong>Source</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new"><strong>Report a bug</strong></a>
</p>

**Private workspace** · `@senly/billing-core` · [Source files](https://github.com/selemondev/senly/tree/dev/packages/billing-core/src)

## Check for yearly pricing

Check whether any plan in a list includes a yearly price with `hasYearlyPricing`.

```ts
import { hasYearlyPricing } from "@senly/billing-core";

const plans = [
	{
		id: "pro",
		name: "Pro",
		price: { monthly: "KES 1,500 / month", yearly: "KES 15,000 / year" },
		features: ["Usage reports", "Team access"],
	},
];
console.log(hasYearlyPricing(plans));
```

The helper returns `true` when any plan has yearly pricing and `false` otherwise. Use the boolean to show or hide an interval toggle.

Keep DOM rendering, state, and events inside the framework packages.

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

[MIT](https://github.com/selemondev/senly/blob/dev/packages/senly/LICENSE)
