<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly State Machines</h1>

<p align="center">
  Rules for invoice, payment, and subscription status changes.
</p>

<p align="center">
  <a href="https://senly.dev/docs/invoices">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/machines">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly State Machines defines valid status changes for payments, invoices, and subscriptions.

## Features

- **[Invoices](https://senly.dev/docs/invoices)** · Determine when an invoice can be finalized or paid.
- **[Subscriptions](https://senly.dev/docs/subscriptions)** · Determine when a subscription can pause, resume, or end.
- **[Checkout](https://senly.dev/docs/checkout)** · Determine when a checkout session can expire or close.

## Getting Started

### Installation

This package is private to the Senly workspace. Follow the [project setup instructions](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md#set-up-the-project) to install the dependencies.

### Basic Usage

`invoice.ts`

```ts
import { transitionInvoice } from "@senly/machines";
import { InvoiceStatus } from "@senly/shared";

const status = transitionInvoice(InvoiceStatus.DRAFT, { type: "FINALIZE" });
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
