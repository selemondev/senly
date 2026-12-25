<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly React</h1>

<p align="center">
  Pricing tables, checkout forms, and customer portals for React.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ui/react">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/react">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly React adds checkout and subscription management to React apps.

## Features

- **[Pricing](https://senly.dev/docs/ui/pricing-table)** · Compare plans side by side at monthly or yearly prices.
- **[Customer portal](https://senly.dev/docs/ui/customer-portal)** · Subscribers can change plans, cancel a subscription, and view past invoices.
- **[Prepaid credits](https://senly.dev/docs/ui)** · Show customers how much credit they have left.
- **[Wallets](https://senly.dev/docs/ui/wallets)** · Accept USDC payments from a connected wallet.

## Getting Started

### Installation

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

### Basic Usage

Use the [checkout guide](https://senly.dev/docs/ui/checkout) to connect a checkout session.

`src/checkout.tsx`

```tsx
"use client";

import "@senlys/react/styles.css";
import { Checkout, type CheckoutClient } from "@senlys/react";

export function CheckoutPage({ client }: { client: CheckoutClient }) {
	return <Checkout client={client} merchant={{ name: "Acme" }} />;
}
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
