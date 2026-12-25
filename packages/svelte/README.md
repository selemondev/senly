<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Svelte</h1>

<p align="center">
  Render pricing tables, checkout screens, customer portals, invoices, and usage charts in Svelte 5 applications.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ui/svelte"><strong>Documentation</strong></a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/svelte">Source</a> ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Requirements

| Requirement | Supported version                                                 |
| ----------- | ----------------------------------------------------------------- |
| Svelte      | `>=5.57.0`                                                        |
| CSS bundler | Vite, SvelteKit, or another bundler that processes `.css` imports |

## Quick start

| Package manager | Command                           |
| --------------- | --------------------------------- |
| npm             | `npm install @senlys/svelte@next` |
| pnpm            | `pnpm add @senlys/svelte@next`    |
| Yarn            | `yarn add @senlys/svelte@next`    |
| Bun             | `bun add @senlys/svelte@next`     |

Import the stylesheet once in `src/routes/+layout.ts` or `src/routes/+layout.svelte`.

`src/routes/+layout.ts`

```ts
import "@senlys/svelte/styles.css";
```

## Select a billing plan

`src/lib/Plans.svelte`

```svelte
<script lang="ts">
	import { PricingTable, type PricingInterval, type PricingPlan } from "@senlys/svelte";

	let interval = $state<PricingInterval>("yearly");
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
	const onSelect = (planId: string, selectedInterval: PricingInterval) => console.log({ planId, interval: selectedInterval });
</script>

<PricingTable {plans} bind:interval yearlyBadge="2 months free" {onSelect} />
```

Keep each pricing table in one ISO currency. When a customer switches between monthly and yearly, `PricingTable` updates `interval` through `bind:interval` and updates the displayed prices. When a customer selects a plan, the `onSelect` callback receives `planId` and `interval` and logs both values. Send `planId` and `interval` to the backend. The server looks up the stored minor-unit price and currency for that plan and creates a checkout session. For mounted checkout screens, follow the [Checkout guide](https://senly.dev/docs/ui/checkout).

## Billing components

| Category            | Exports                                                                                                                                                         | Guide                                                                                                                      |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Checkout and plans  | `Checkout`, `PricingTable`, `PrepaidCredits`, `MpesaLogo`, `NETWORK_LOGO_COMPONENTS`, `DEFAULT_NETWORKS`, `createCheckoutClient`, `createHttpCheckoutTransport` | [Checkout](https://senly.dev/docs/ui/checkout), [Pricing table](https://senly.dev/docs/ui/pricing-table)                   |
| Portal and invoices | `CustomerPortal`, `InvoiceList`, `InvoiceDetail`, `createCustomerPortalClient`                                                                                  | [Customer portal](https://senly.dev/docs/ui/customer-portal), [Portal sessions](https://senly.dev/docs/ui/portal-sessions) |
| Usage               | `UsageMeters`, `UsageChart`, `UsageSummary`, `UsageBreakdown`, `UsageAlerts`, `UsageEvents`                                                                     | [Usage-based billing](https://senly.dev/docs/metering)                                                                     |
| Building blocks     | `AnimatedNumber`, `HoldToConfirm`, `ScrollFadeList`                                                                                                             | [Svelte setup](https://senly.dev/docs/ui/svelte)                                                                           |
| Wallet subpaths     | `@senlys/svelte/wallets/evm`, `@senlys/svelte/wallets/solana`, `@senlys/svelte/wallets/tron`, `@senlys/svelte/wallets/walletconnect`                            | [Wallet buttons](https://senly.dev/docs/ui/wallets)                                                                        |

## Documentation

- [Svelte setup](https://senly.dev/docs/ui/svelte)
- [Stylesheets](https://senly.dev/docs/ui/styles)
- [Theming](https://senly.dev/docs/ui/theming)
- [Server rendering](https://senly.dev/docs/ui/server-rendering)
- [Wallet buttons](https://senly.dev/docs/ui/wallets)
- [Content Security Policy](https://senly.dev/docs/ui/content-security-policy)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/svelte/LICENSE). © 2026 Senly.
