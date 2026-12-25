<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Billing Core</h1>

<p align="center">
  Shared behavior for pricing, checkout, and account pages.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ui/pricing-table">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/billing-core">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Billing Core defines how pricing tables, checkout forms, and customer portals behave across React, Vue, and Svelte.

## Features

- **[Pricing tables](https://senly.dev/docs/ui/pricing-table)** · Show monthly and yearly prices.
- **[Customer portal](https://senly.dev/docs/ui/customer-portal)** · Show whether an invoice is open or paid.
- **[Checkout](https://senly.dev/docs/ui/checkout)** · Show the available payment methods and the total due.

## Getting Started

### Installation

This package is private to the Senly workspace. Follow the [project setup instructions](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md#set-up-the-project) to install the dependencies.

### Basic Usage

`pricing.ts`

```ts
import { hasYearlyPricing } from "@senly/billing-core";

const plans = [
	{
		id: "pro",
		name: "Pro",
		price: { monthly: "USD 20", yearly: "USD 200" },
		features: ["Team access"],
	},
];

const showYearly = hasYearlyPricing(plans);
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
