<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Vue</h1>

<p align="center">
  Billing pages for Vue and Nuxt.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ui/vue">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/vue">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Vue includes checkout forms, customer portals, and usage charts for Vue and Nuxt.

## Features

- **[Pricing tables](https://senly.dev/docs/ui/pricing-table)** · Show the cost and features of each plan.
- **[Customer portal](https://senly.dev/docs/ui/customer-portal)** · Keep invoices, subscriptions, and saved payment methods on one page.
- **[Usage charts](https://senly.dev/docs/metering)** · Plot daily usage over a billing period.
- **[Checkout](https://senly.dev/docs/ui/checkout)** · Customers can choose a payment method and see the total in their selected currency.

## Getting Started

### Installation

Use Vue 3.5 or later and a build tool that supports CSS imports.

```sh
npm install @senlys/vue@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/vue@next`
- Yarn · `yarn add @senlys/vue@next`
- Bun · `bun add @senlys/vue@next`

</details>

### Basic Usage

`src/components/Plans.vue`

```vue
<script setup lang="ts">
import "@senlys/vue/styles.css";
import { PricingTable } from "@senlys/vue";

const plans = [
	{
		id: "pro",
		name: "Pro",
		price: { monthly: "USD 20 / month" },
		features: ["Team access"],
	},
];
</script>

<template>
	<PricingTable :plans="plans" @select="console.log" />
</template>
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
