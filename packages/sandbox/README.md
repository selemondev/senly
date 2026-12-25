<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Sandbox</h1>

<p align="center">
  Test M-PESA and stablecoin payments locally.
</p>

<p align="center">
  <a href="https://senly.dev/docs/sandbox">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/sandbox">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Sandbox simulates M-PESA and stablecoin payments without moving money.

## Features

- **[M-PESA](https://senly.dev/docs/sandbox)** · Test successful payments, cancellations, and insufficient funds.
- **[Stablecoins](https://senly.dev/docs/sandbox)** · Simulate USDC payments on EVM networks and Solana, or USDT payments on Tron.
- **[Notifications](https://senly.dev/docs/sandbox#test-phone-numbers)** · Simulate duplicate or missing payment notifications.
- **[Automated tests](https://senly.dev/docs/sandbox)** · Test payments in memory without starting a separate server.

## Getting Started

### Installation

Use Node.js 24 or later, or Bun. Keep the sandbox on `127.0.0.1`. Anyone who can reach it can control the test payments.

```sh
npm install -D @senlys/sandbox@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add -D @senlys/sandbox@next`
- Yarn · `yarn add -D @senlys/sandbox@next`
- Bun · `bun add -D @senlys/sandbox@next`

</details>

### Basic Usage

```sh
npx senly-sandbox
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm exec senly-sandbox`
- Yarn · `yarn senly-sandbox`
- Bun · `bun run senly-sandbox`

</details>

Open the [sandbox guide](https://senly.dev/docs/sandbox) for test numbers and network addresses.

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
