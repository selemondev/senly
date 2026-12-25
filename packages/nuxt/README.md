<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Nuxt</h1>

<p align="center">
  Checkout and account pages for Nuxt.
</p>

<p align="center">
  <a href="https://senly.dev/docs/frameworks/nuxt">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/nuxt">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Nuxt includes checkout and customer portal pages for Nuxt apps.

## Features

- **[Subscription checkout](https://senly.dev/docs/frameworks/nuxt)** · Let customers choose a plan and start a subscription.
- **[Customer portal](https://senly.dev/docs/ui/customer-portal)** · Give customers a place to manage subscriptions and pay invoices.
- **[Vue components](https://senly.dev/docs/ui/vue)** · Add usage charts and prepaid credit balances to existing pages.

## Getting Started

### Installation

The module requires Node.js 24 or later, Nuxt 4.7 or later in the 4.x series, PostgreSQL, and standalone Redis.

Follow the [manual setup guide](https://senly.dev/docs/frameworks/nuxt#manual-setup) while the Nuxt module is unavailable on npm.

### Basic Usage

If you already have the [Nuxt module](https://senly.dev/docs/frameworks/nuxt), add these files at the project root.

`nuxt.config.ts`

```ts
export default defineNuxtConfig({
	modules: ["@senlys/nuxt"],
});
```

`billing.ts`

```ts
import { defineSenlyConfig } from "@senlys/nuxt/config";

export default defineSenlyConfig({
	version: "2026-11-26",
	database: "postgres",
	trustSocketAddress: true,
});
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
