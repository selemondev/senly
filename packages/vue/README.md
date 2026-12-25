<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Vue</h1>

<p align="center">
  Render pricing tables, checkout screens, customer portals, invoices, and usage charts in Vue applications.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ui/vue"><strong>Documentation</strong></a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/vue">Source</a> ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Requirements

| Requirement | Supported version                                            |
| ----------- | ------------------------------------------------------------ |
| Vue         | `>=3.5.0`                                                    |
| CSS bundler | Vite, Nuxt, or another bundler that processes `.css` imports |

## Quick start

| Package manager | Command                        |
| --------------- | ------------------------------ |
| npm             | `npm install @senlys/vue@next` |
| pnpm            | `pnpm add @senlys/vue@next`    |
| Yarn            | `yarn add @senlys/vue@next`    |
| Bun             | `bun add @senlys/vue@next`     |

Import the stylesheet once in `src/main.ts`. In Nuxt, add the stylesheet path to `css` in `nuxt.config.ts`.

`src/main.ts`

```ts
import "@senlys/vue/styles.css";
```

## Bind billing intervals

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

## Billing components

| Category            | Exports                                                                                                                                     | Guide                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Checkout and plans  | `Checkout`, `PricingTable`, `PrepaidCredits`, `MpesaLogo`, `NETWORK_LOGO_COMPONENTS`, `createCheckoutClient`, `createHttpCheckoutTransport` | [Checkout](https://senly.dev/docs/ui/checkout), [Pricing table](https://senly.dev/docs/ui/pricing-table)                   |
| Portal and invoices | `CustomerPortal`, `InvoiceList`, `InvoiceDetail`, `createCustomerPortalClient`                                                              | [Customer portal](https://senly.dev/docs/ui/customer-portal), [Portal sessions](https://senly.dev/docs/ui/portal-sessions) |
| Usage               | `UsageMeters`, `UsageChart`, `UsageSummary`, `UsageBreakdown`, `UsageAlerts`, `UsageEvents`                                                 | [Usage-based billing](https://senly.dev/docs/metering)                                                                     |
| Building blocks     | `AnimatedNumber`, `HoldToConfirm`, `ScrollFadeList`                                                                                         | [Vue setup](https://senly.dev/docs/ui/vue)                                                                                 |
| Wallet subpaths     | `@senlys/vue/wallets/evm`, `@senlys/vue/wallets/solana`, `@senlys/vue/wallets/tron`, `@senlys/vue/wallets/walletconnect`                    | [Wallet buttons](https://senly.dev/docs/ui/wallets)                                                                        |

## Documentation

- [Vue setup](https://senly.dev/docs/ui/vue)
- [Stylesheets](https://senly.dev/docs/ui/styles)
- [Theming](https://senly.dev/docs/ui/theming)
- [Server rendering](https://senly.dev/docs/ui/server-rendering)
- [Wallet buttons](https://senly.dev/docs/ui/wallets)
- [Content Security Policy](https://senly.dev/docs/ui/content-security-policy)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/vue/LICENSE). © 2026 Senly.
