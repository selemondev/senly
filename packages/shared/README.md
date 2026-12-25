<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Shared</h1>

<p align="center">
  Money, customer benefits, and usage limits.
</p>

<p align="center">
  <a href="https://senly.dev/docs/concepts/money">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/shared">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Shared defines money, customer benefits, and usage limits across Senly packages.

## Features

- **[Amounts](https://senly.dev/docs/concepts/money)** · Record each amount in minor units with its currency.
- **[Totals](https://senly.dev/docs/concepts/money)** · Keep balances in their original currencies.
- **[Customer limits](https://senly.dev/docs/concepts/customers)** · Record each customer’s allowance, usage, and remaining balance.

## Getting Started

### Installation

This package is private to the Senly workspace. Follow the [project setup instructions](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md#set-up-the-project) to install the dependencies.

### Basic Usage

`total.ts`

```ts
import { addMoney, money } from "@senly/shared";

const total = addMoney(money(1500, "USD"), money(500, "USD"));
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
