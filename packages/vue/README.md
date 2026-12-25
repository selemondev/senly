<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Vue</h1>

<p align="center">
  Add checkout and customer billing pages to Vue apps.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ui/vue">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/vue">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Vue gives you billing components for Vue and Nuxt. Customers can compare plans, pay for a subscription, and view invoices in your app.

## Features

- **[Plan selection](https://senly.dev/docs/ui/pricing-table)** · Use `v-model:interval` to switch between monthly and yearly prices.
- **[Customer portal](https://senly.dev/docs/ui/customer-portal)** · Let customers review subscriptions and invoices.
- **[Usage](https://senly.dev/docs/metering)** · Show customers how much they have used during the billing period.
- **[Wallets](https://senly.dev/docs/ui/wallets)** · Add wallet buttons for stablecoin payments.

## Getting Started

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

Import the stylesheet once in `src/main.ts`. In Nuxt, add the stylesheet path to `css` in `nuxt.config.ts`.

`src/main.ts`

```ts
import "@senlys/vue/styles.css";
```

Keep each pricing table in one currency. Follow the [checkout guide](https://senly.dev/docs/ui/checkout) to create a checkout session on your server.

<details>
<summary>Bind billing intervals</summary>

`src/components/Plans.vue`

```vue
<script setup lang="ts">
import {
	PricingTable,
	type PricingInterval,
	type PricingPlan,
} from "@senlys/vue";
import { ref } from "vue";

const interval = ref<PricingInterval>("yearly");
const plans: PricingPlan[] = [
	{
		id: "starter-usd",
		name: "Starter",
		price: { monthly: "USD 15 / month", yearly: "USD 150 / year" },
		features: ["Hosted checkout", "Customer portal"],
	},
	{
		id: "pro-usd",
		name: "Pro",
		price: { monthly: "USD 49 / month", yearly: "USD 490 / year" },
		features: ["Usage billing", "Prepaid credits"],
	},
];
const onSelect = (planId: string, selectedInterval: PricingInterval) =>
	console.log({ planId, interval: selectedInterval });
</script>
<template>
	<PricingTable
		v-model:interval="interval"
		:plans="plans"
		yearly-badge="2 months free"
		@select="onSelect"
	/>
</template>
```

Keep each pricing table in one ISO currency. When a customer switches between monthly and yearly, `PricingTable` updates `interval` through `v-model:interval` and updates the displayed prices. When a customer selects a plan, `PricingTable` emits `planId` and `interval` to `@select`, and `onSelect` logs both values. Send `planId` and `interval` to the backend. The server looks up the stored minor-unit price and currency for that plan and creates a checkout session. For mounted checkout screens, follow the [Checkout guide](https://senly.dev/docs/ui/checkout).

</details>

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
