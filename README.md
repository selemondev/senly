<p align="center">
  <a href="https://senly.dev">
    <img src="apps/docs/public/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly</h1>

<p align="center">
  Billing Infrastructure For The Modern Era.
</p>

<p align="center">
  <a href="https://senly.dev/docs">Documentation</a> ·
  <a href="https://senly.dev/ui">UI</a> ·
  <a href="https://senly.dev/schema">Schema</a> ·
  <a href="https://senly.dev/studio">Studio</a> ·
  <a href="https://senly.dev/cli">CLI</a>
</p>

Senly is an open-source, programmable billing framework for TypeScript. Use it to accept payments, manage subscriptions, send invoices, and charge customers for what they use.

## Why Senly?

You host Senly on your own infrastructure. Your billing data stays in your database, and you collect payments with your own credentials. Senly takes no share of your revenue.

Accept mobile money through [M-PESA](https://senly.dev/docs/payments) or stablecoin payments in USDC and USDT. With [x402](https://senly.dev/docs/x402), you can charge for individual API requests.

Use the [billing components](https://senly.dev/docs/ui) for React, Vue, and Svelte, or build your own checkout. Extend Senly with [plugins](https://senly.dev/docs/plugins) and test payments locally in the [sandbox](https://senly.dev/docs/sandbox).

## Getting Started

### Installation

Start in a project folder or an empty folder. Use Node.js 24 or later with npm, pnpm, or Yarn. For Bun, use the `bunx` command below.

```sh
npx @senlys/cli@next init
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm dlx @senlys/cli@next init`
- Yarn · `yarn dlx @senlys/cli@next init`
- Bun · `bunx @senlys/cli@next init`

</details>

### Basic Usage

Create a product on the server. This example uses `src/billing.ts` from [CLI setup](https://senly.dev/docs/cli/init).

`src/product.ts`

```ts
import { billing } from "./billing";

const product = await billing.products.create({ name: "Pro" });
```

Read the [basic usage guide](https://senly.dev/docs/basic-usage) to set a price and start a checkout.

## Contributing

Contributions are welcome. [Report a bug or suggest a feature](https://github.com/selemondev/senly/issues), or [contribute code and documentation](CONTRIBUTING.md).

[Code of Conduct](CODE_OF_CONDUCT.md) · [Security Policy](SECURITY.md)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
