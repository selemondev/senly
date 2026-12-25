<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Studio</h1>

<p align="center">
  A local dashboard for Senly billing data.
</p>

<p align="center">
  <a href="https://senly.dev/docs/studio/launch">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/studio">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Studio is a local dashboard for customers, payments, invoices, and webhook deliveries.

## Features

- **[Billing history](https://senly.dev/docs/studio/local-workflow)** · Review subscriptions and invoices for a customer.
- **[Webhook deliveries](https://senly.dev/docs/studio/webhooks)** · See what Senly sent and how the receiving app responded.
- **[Read-only mode](https://senly.dev/docs/studio/access)** · Browse billing records without editing them.
- **[Test clocks](https://senly.dev/docs/studio/local-workflow)** · See the simulated date and time for a subscription test.

## Getting Started

### Installation

Use Node.js 24 or later, or Bun. These commands expect your billing setup at `./src/billing.ts`.

```sh
npm install -D @senlys/studio@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add -D @senlys/studio@next`
- Yarn · `yarn add -D @senlys/studio@next`
- Bun · `bun add -D @senlys/studio@next`

</details>

### Basic Usage

```sh
NODE_ENV=development npx studio --instance ./src/billing.ts --read-only --no-open
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `NODE_ENV=development pnpm exec studio --instance ./src/billing.ts --read-only --no-open`
- Yarn · `NODE_ENV=development yarn studio --instance ./src/billing.ts --read-only --no-open`
- Bun · `NODE_ENV=development bun run studio --instance ./src/billing.ts --read-only --no-open`

</details>

Open the address printed in the terminal.

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
