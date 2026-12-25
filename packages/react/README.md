<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly React</h1>

<p align="center">
  Add checkout and customer billing pages to React apps.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ui/react">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/react">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly React gives you ready-made billing components. Customers can compare plans, pay for a subscription, and review invoices inside your React app.

## Features

- **[Plan selection](https://senly.dev/docs/ui/pricing-table)** · Use `onSelect` to get the plan ID and billing interval a customer chose.
- **[Customer portal](https://senly.dev/docs/ui/customer-portal)** · Let customers review subscriptions and invoices.
- **[Usage](https://senly.dev/docs/metering)** · Show customers how much they have used during the billing period.
- **[Wallets](https://senly.dev/docs/ui/wallets)** · Add wallet buttons for stablecoin payments.

## Getting Started

Use React 18.2 or later and a build tool that supports CSS imports.

```sh
npm install @senlys/react@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/react@next`
- Yarn · `yarn add @senlys/react@next`
- Bun · `bun add @senlys/react@next`

</details>

Import the stylesheet once in the root client entry (`src/main.tsx` in Vite or `app/layout.tsx` in Next.js).

`src/main.tsx`

```ts
import "@senlys/react/styles.css";
```

Keep each pricing table in one currency. Follow the [checkout guide](https://senly.dev/docs/ui/checkout) to create a checkout session on your server.

<details>
<summary>Render a pricing table</summary>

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

</details>

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
