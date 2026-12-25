<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Billing Core</h1>

<p align="center">
  Format prices, inspect billing plans, and share checkout labels across the React, Vue, and Svelte packages.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ui/pricing-table"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/billing-core">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

The Billing Core package is private to the Senly workspace and has no standalone install.

## Requirements

The peer dependencies below are optional and apply only to specific wallet flows. Yearly pricing helpers require none of these dependencies.

| Peer dependency                         | Supported version |
| --------------------------------------- | ----------------- |
| `@solana-mobile/wallet-standard-mobile` | `^0.7.1`          |
| `@solana-program/token`                 | `^0.18.0`         |
| `@solana/kit`                           | `^8.6.0`          |
| `@solana/wallet-standard-features`      | `^1.5.0`          |
| `@wallet-standard/app`                  | `^1.1.1`          |
| `@walletconnect/universal-provider`     | `^2.26.0`         |
| `viem`                                  | `^2.58.0`         |

## Detect yearly pricing

Call `hasYearlyPricing` to inspect whether any plan includes a yearly price.

`pricing-toggle.ts`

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

The example prints `true`. When every plan omits a `yearly` price, `hasYearlyPricing` returns `false`. Use the boolean result to show or hide a billing interval toggle.

## Source files

- [`checkout-client.ts`](./src/checkout-client.ts)
- [`pricing-table.ts`](./src/pricing-table.ts)
- [`customer-portal.ts`](./src/customer-portal.ts)
- [`format.ts`](./src/format.ts)

## Documentation

- [Checkout](https://senly.dev/docs/ui/checkout)
- [Pricing tables](https://senly.dev/docs/ui/pricing-table)
- [Customer portal](https://senly.dev/docs/ui/customer-portal)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/billing-core/LICENSE). © 2026 Senly.
