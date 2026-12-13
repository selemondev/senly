<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly State Machines</h1>

<p align="center">
  Private package defining XState lifecycle rules for invoices, payments, and subscriptions.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/invoices"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/machines"><strong>Source</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new"><strong>Report a bug</strong></a>
</p>

**Private workspace** · `@senly/machines` · [Source files](https://github.com/selemondev/senly/tree/dev/packages/machines/src)

## Validate invoice state transitions

Check transition eligibility with `canTransitionInvoice` before moving an invoice to the next state.

```ts
import { canTransitionInvoice, transitionInvoice } from "@senly/machines";
import { InvoiceStatus } from "@senly/shared";

const current = InvoiceStatus.DRAFT;
if (canTransitionInvoice(current, { type: "FINALIZE" })) {
	const next = transitionInvoice(current, { type: "FINALIZE" });
	console.log(next);
}
```

Valid transitions return the next state, and invalid transitions fail validation. Verify eligibility before writing state changes.

When a lifecycle rule changes, test both allowed and rejected transitions and keep all rules inside these machines.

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

[MIT](https://github.com/selemondev/senly/blob/dev/packages/machines/LICENSE)
