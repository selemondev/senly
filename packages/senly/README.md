<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Core</h1>

<p align="center">
  Server-side billing for TypeScript apps.
</p>

<p align="center">
  <a href="https://senly.dev/docs/manual-setup">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/senly">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Core manages payments, subscriptions, and invoices in TypeScript applications.

## Features

- **[Checkout](https://senly.dev/docs/checkout)** · Accept a one-time payment or start a subscription.
- **[Subscriptions](https://senly.dev/docs/subscriptions)** · Send invoices when a plan renews each month or year.
- **[Usage billing](https://senly.dev/docs/metering)** · Apply prepaid credits before charging for extra usage.
- **[Currencies](https://senly.dev/docs/concepts/money)** · Keep separate balances and invoice totals for each currency.

## Getting Started

### Installation

Use Node.js 24 or later, or Bun. Senly needs Redis and either PostgreSQL or MySQL.

```sh
npm install @senlys/core@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/core@next`
- Yarn · `yarn add @senlys/core@next`
- Bun · `bun add @senlys/core@next`

</details>

### Basic Usage

Follow the [setup guide](https://senly.dev/docs/manual-setup) to create `src/billing.ts`. Keep payment credentials on the server.

`src/customers.ts`

```ts
import { billing } from "./billing";

const { data: customers } = await billing.customers.list({ limit: 10 });
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
