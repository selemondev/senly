<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly React</h1>

<p align="center">
  Render pricing tables, checkout screens, customer portals, invoices, and usage charts in React applications.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ui/react"><strong>Documentation</strong></a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/react">Source</a> ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Requirements

| Requirement | Supported version                                               |
| ----------- | --------------------------------------------------------------- |
| React       | `>=18.2.0` (interactive components include `"use client"`)      |
| CSS bundler | Vite, Next.js, or another bundler that processes `.css` imports |

## Quick start

| Package manager | Command                          |
| --------------- | -------------------------------- |
| npm             | `npm install @senlys/react@next` |
| pnpm            | `pnpm add @senlys/react@next`    |
| Yarn            | `yarn add @senlys/react@next`    |
| Bun             | `bun add @senlys/react@next`     |

Import the stylesheet once in the root client entry (`src/main.tsx` in Vite or `app/layout.tsx` in Next.js).

`src/main.tsx`

```ts
import "@senlys/react/styles.css";
```

## Render a pricing table

`src/plans.tsx`

```tsx
"use client";

import {
	PricingTable,
	type PricingInterval,
	type PricingPlan,
} from "@senlys/react";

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

export function Plans() {
	const onSelect = (planId: string, interval: PricingInterval) =>
		console.log({ planId, interval });
	return (
		<PricingTable
			plans={plans}
			defaultInterval="yearly"
			yearlyBadge="2 months free"
			onSelect={onSelect}
		/>
	);
}
```

Keep each pricing table in one ISO currency. When a customer switches between monthly and yearly, `PricingTable` updates the displayed prices. When a customer selects a plan, the `onSelect` prop receives `planId` and `interval` and logs both values. Send `planId` and `interval` to the backend. The server looks up the stored minor-unit price and currency for that plan and creates a checkout session. For mounted checkout screens, follow the [Checkout guide](https://senly.dev/docs/ui/checkout).

## Billing components

| Category            | Exports                                                                                                                          | Guide                                                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Checkout and plans  | `Checkout`, `PricingTable`, `PrepaidCredits`, `MpesaLogo`, `createCheckoutClient`, `createHttpCheckoutTransport`                 | [Checkout](https://senly.dev/docs/ui/checkout), [Pricing table](https://senly.dev/docs/ui/pricing-table)                   |
| Portal and invoices | `CustomerPortal`, `InvoiceList`, `InvoiceDetail`, `createCustomerPortalClient`                                                   | [Customer portal](https://senly.dev/docs/ui/customer-portal), [Portal sessions](https://senly.dev/docs/ui/portal-sessions) |
| Usage               | `UsageMeters`, `UsageChart`, `UsageSummary`, `UsageBreakdown`, `UsageAlerts`, `UsageEvents`                                      | [Usage-based billing](https://senly.dev/docs/metering)                                                                     |
| Building blocks     | `AnimatedNumber`, `HoldToConfirm`, `ScrollFadeList`                                                                              | [React setup](https://senly.dev/docs/ui/react)                                                                             |
| Wallet subpaths     | `@senlys/react/wallets/evm`, `@senlys/react/wallets/solana`, `@senlys/react/wallets/tron`, `@senlys/react/wallets/walletconnect` | [Wallet buttons](https://senly.dev/docs/ui/wallets)                                                                        |

## Documentation

- [React setup](https://senly.dev/docs/ui/react)
- [Stylesheets](https://senly.dev/docs/ui/styles)
- [Theming](https://senly.dev/docs/ui/theming)
- [Server rendering](https://senly.dev/docs/ui/server-rendering)
- [Wallet buttons](https://senly.dev/docs/ui/wallets)
- [Content Security Policy](https://senly.dev/docs/ui/content-security-policy)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/react/LICENSE). © 2026 Senly.
