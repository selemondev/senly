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

## Introduction

Senly is an open-source, programmable billing framework for TypeScript. You can accept payments, manage subscriptions, and charge customers for what they use. Host Senly on your own infrastructure and keep control of your billing data.

## Features

- **[Billing](https://senly.dev/docs/subscriptions)** · Set prices, add checkout to your app, and send invoices for one-time purchases or subscriptions.
- **[Payments](https://senly.dev/docs/payments)** · Accept mobile money through M-PESA and stablecoin payments in USDC and USDT. Use [x402](https://senly.dev/docs/x402) to charge per API request with USDC on Base.
- **[Usage metering](https://senly.dev/docs/metering)** · Track API calls and let customers pay for usage with prepaid credits.
- **[Entitlements](https://senly.dev/docs/benefits)** · Give subscribers access to features, downloads, and license keys.
- **[Plugins](https://senly.dev/docs/plugins)** · Connect subscriptions to other services. The Discord plugin assigns roles to subscribers.
- **[UI](https://senly.dev/docs/ui)** · Add pricing tables, checkout forms, and customer portals to React, Vue, and Svelte apps.
- **[Studio](https://senly.dev/docs/studio)** · Look up customers and see the status of individual payments and invoices.
- **[Sandbox](https://senly.dev/docs/sandbox)** · Simulate payments locally. Use a test clock to skip ahead to the next subscription renewal.
- **[Agentic commerce](https://senly.dev/docs/agents)** · Set a limit on how much an agent can spend per order in each currency. A person must approve each order before payment.
- **[Ownership](https://senly.dev/docs/introduction)** · Use your own database and payment credentials. Senly takes no share of your revenue.

## Getting Started

Start in your project folder or an empty folder. Use Node.js 24 or later with npm, pnpm, or Yarn. For Bun, use the `bunx` command below.

```sh
npx @senlys/cli@next init
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm dlx @senlys/cli@next init`
- Yarn · `yarn dlx @senlys/cli@next init`
- Bun · `bunx @senlys/cli@next init`

</details>

Read the [documentation](https://senly.dev/docs) to choose a framework or test your first payment. You do not need a live payment account for local tests.

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](packages/senly/LICENSE) © 2026 Selemon Brahanu.
