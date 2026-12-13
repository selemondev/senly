<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Vue</h1>

<p align="center">
  Render pricing tables, checkout forms, and customer portals in Vue apps.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/ui/vue"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/vue"><strong>Source</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new"><strong>Report a bug</strong></a>
</p>

`@senlys/vue` · Vue 3.5+

## Quick start

| Package manager | Install                        |
| --------------- | ------------------------------ |
| `npm`           | `npm install @senlys/vue@next` |
| `pnpm`          | `pnpm add @senlys/vue@next`    |
| `Yarn`          | `yarn add @senlys/vue@next`    |
| `Bun`           | `bun add @senlys/vue@next`     |

## Bind billing intervals

Bind `PricingTable` intervals with `v-model` and listen for plan selection.

```vue
<script setup lang="ts">
import { PricingTable } from "@senlys/vue";
import { ref } from "vue";

import "@senlys/vue/styles.css";

const interval = ref<"monthly" | "yearly">("monthly");
const plans = [
	{
		id: "pro",
		name: "Pro",
		price: { monthly: "KES 1,500 / month", yearly: "KES 15,000 / year" },
		features: ["Usage reports", "Team access"],
	},
];

function select(id: string, period: string) {
	console.log(id, period);
}
</script>

<template>
	<PricingTable :plans="plans" v-model:interval="interval" @select="select" />
</template>
```

Choosing a tier emits the plan ID and billing interval. Pass only those two values to a server checkout route.

Import the stylesheet once in the Vue entry file, and validate plan prices on the server before creating checkout.

## Billing components

| Component        | Guide                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------- |
| `PricingTable`   | [Plan selection and billing intervals](https://beta.senly.dev/docs/ui/pricing-table)         |
| `Checkout`       | [Checkout sessions and payment methods](https://beta.senly.dev/docs/ui/checkout)             |
| `CustomerPortal` | [Customer billing details and subscriptions](https://beta.senly.dev/docs/ui/customer-portal) |
| `UsageChart`     | [Usage meters and events](https://beta.senly.dev/docs/metering)                              |

## Documentation

- [Vue setup](https://beta.senly.dev/docs/ui/vue)
- [Stylesheets](https://beta.senly.dev/docs/ui/styles)
- [Server rendering](https://beta.senly.dev/docs/ui/server-rendering)

## License

[MIT](https://github.com/selemondev/senly/blob/dev/packages/senly/LICENSE)
