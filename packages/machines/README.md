<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly State Machines</h1>

<p align="center">
  Control allowed state transitions for invoices, payments, and subscriptions across Senly packages.
</p>

<p align="center">
  <a href="https://senly.dev/docs/invoices"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/machines">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

The State Machines package is private to the Senly workspace and has no standalone install.

## Guard invoice state transitions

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

## Source files

- [`invoice/invoice.machine.ts`](./src/invoice/invoice.machine.ts)
- [`invoice/invoice.transition.machine.ts`](./src/invoice/invoice.transition.machine.ts)
- [`lifecycle.ts`](./src/lifecycle.ts)
- [`registry.ts`](./src/registry.ts)

## Documentation

- [Invoices](https://senly.dev/docs/invoices)
- [Subscriptions](https://senly.dev/docs/subscriptions)
- [Checkout sessions](https://senly.dev/docs/checkout)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/machines/LICENSE). © 2026 Senly.
