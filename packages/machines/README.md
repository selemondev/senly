<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly State Machines</h1>

<p align="center">
  Private workspace package defining XState lifecycle rules for invoices, payments, and subscriptions.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/invoices"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/machines">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

This private workspace package is bundled into public Senly packages and is not published to npm.

## Guard invoice state transitions

Inspect transition eligibility with `canTransitionInvoice` before moving an invoice to the next state.

```ts
import { canTransitionInvoice, transitionInvoice } from "@senly/machines";
import { InvoiceStatus } from "@senly/shared";

const current = InvoiceStatus.DRAFT;
if (canTransitionInvoice(current, { type: "FINALIZE" })) {
	const next = transitionInvoice(current, { type: "FINALIZE" });
	console.log(next);
}
```

Allowed transitions return the next state, and disallowed transitions fail before persistence. Make sure that a transition is allowed before writing state changes. When a lifecycle rule changes, test both allowed and rejected transitions and keep all rules inside these machines.

## Source files

- [`invoice/invoice.machine.ts`](./src/invoice/invoice.machine.ts)
- [`invoice/invoice.transition.machine.ts`](./src/invoice/invoice.transition.machine.ts)
- [`lifecycle.ts`](./src/lifecycle.ts)
- [`registry.ts`](./src/registry.ts)

## Documentation

- [Invoices](https://beta.senly.dev/docs/invoices)
- [Subscriptions](https://beta.senly.dev/docs/subscriptions)
- [Checkout sessions](https://beta.senly.dev/docs/checkout)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/machines/LICENSE). © 2026 Senly.
