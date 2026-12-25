<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly State Machines</h1>

<p align="center">
  Find out which billing status changes are allowed.
</p>

<p align="center">
  <a href="https://senly.dev/docs/invoices">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/machines">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly State Machines defines how invoices, subscriptions, and payments change status. For example, finalizing a draft invoice changes its status to `OPEN`.

## Features

- **[Invoice transitions](https://senly.dev/docs/invoices)** · Find out whether a draft invoice can be finalized.
- **[Subscriptions](https://senly.dev/docs/subscriptions)** · Determine when a subscription can be canceled.
- **[Checkout sessions](https://senly.dev/docs/checkout)** · Determine whether a checkout session can expire.

## Getting Started

This package is private to the Senly workspace. It has no separate install.

Before saving an invoice state change, call `canTransitionInvoice` to see whether the invoice can change state, then call `transitionInvoice` to get the next state.

`finalize-invoice.ts`

```ts
import { canTransitionInvoice, transitionInvoice } from "@senly/machines";
import { InvoiceStatus } from "@senly/shared";

const current = InvoiceStatus.DRAFT;
if (canTransitionInvoice(current, { type: "FINALIZE" })) {
	const next = transitionInvoice(current, { type: "FINALIZE" });
	console.log(next);
}
```

The example prints `OPEN` when `FINALIZE` moves the invoice from `DRAFT`. Disallowed transitions fail before database writes. Make sure that a transition is allowed before writing state changes.

See the [invoice guide](https://senly.dev/docs/invoices) for the full billing cycle.

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
