<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Billing Core</h1>

<p align="center">
  Keep pricing tables, checkout, and customer portals consistent.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ui/pricing-table">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/billing-core">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Billing Core gives the React, Vue, and Svelte components the same rules for displaying plans and payment options.

## Features

- **[Yearly pricing](https://senly.dev/docs/ui/pricing-table)** · Show the yearly option only when a plan has a yearly price.
- **[Portal labels](https://senly.dev/docs/ui/customer-portal)** · Use the same invoice and subscription labels in each customer portal.
- **[Checkout labels](https://senly.dev/docs/ui/checkout)** · Use the same labels for payment methods across frameworks.

## Getting Started

This package is private to the Senly workspace. The pricing example works without any wallet libraries.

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

See the [pricing table guide](https://senly.dev/docs/ui/pricing-table) for a complete plan selector.

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
