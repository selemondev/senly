---
name: senly
description: Use when adding or changing billing in a project that uses Senly (@senly/core), such as checkouts, subscriptions, usage meters, seats, invoices, refunds or the billing config in billing.ts.
---

# Senly billing

Senly runs billing inside this app. One instance, usually exported as `billing` from `src/billing.ts`, owns the
database tables, the payment provider calls, webhooks and emails. The HTTP handler is mounted under `/api/billing`.

## Rules

- Call the flat SDK from server code: `billing.<resource>.<action>(params)`. Never call it from the browser.
- Never read from or write to Senly tables with SQL, an ORM or a migration you wrote by hand. The SDK keeps the
  ledger, events, invoices and webhooks consistent; a direct write breaks them.
- https://senly.app/docs/lifecycles lists each resource's statuses and the moves allowed from each. A status changes
  only through the SDK action, a provider result or a scheduled job that performs the move.
- Amounts are integers in the currency's minor unit (cents). `2500` is 25.00.
- Pass an `idempotency_key` for anything that can be retried, such as meter events from a request handler.
- After changing `billing.ts` (plugins, options, the schema it generates), run `npx @senly/cli migrate`.
- Check the setup with `npx @senly/cli doctor` before you report the work as done.

## Resources

`customers`, `checkout.sessions`, `products`, `prices`, `subscriptions`, `subscriptionItems` (and `.seats`),
`invoices`, `invoiceItems`, `paymentIntents`, `paymentMethods`, `refunds`, `discounts`, `benefits`, `licenseKeys`,
`meters`, `meterEvents`, `usageRecords`, `webhooks`, `events`, `agents` (identities, policies, quotes, orders).

Let TypeScript tell you the exact parameters; they use snake_case, like `customer_id` and `line_items`.

## Examples

```ts
import { billing } from "./billing";

// Start a subscription checkout and redirect the buyer to the URL.
const checkout = await billing.checkout.sessions.create(
	{
		mode: "SUBSCRIPTION",
		customer_id: customerId,
		line_items: [{ price_id: priceId, quantity: 1 }],
		success_url: "/welcome",
		cancel_url: "/pricing",
	},
	{ idempotencyKey: `checkout-${customerId}-${priceId}-${attemptId}` },
);

// Read a customer's subscriptions to gate features.
const { data } = await billing.subscriptions.list({ customer_id: customerId });

// Record usage for a metered price.
await billing.meterEvents.create({
	external_customer_id: userId,
	event_name: "api.call",
	idempotency_key: requestId,
});
```

## Commands

- `npx @senly/cli migrate` applies schema changes to the database. `--dry-run` prints the plan only. Commands that load the
  billing file restart in the app's runtime (`--runtime`, `SENLY_RUNTIME`, `senly.json`, `bun.lock`, then Node).
- `npx @senly/cli doctor` checks the config, env keys, database and the mounted route.
- `npx @senly/cli listen` streams payment events from the running dev app. `--timeout 2m` stops it after two minutes, and CI runs need it.
- `npx @senly/cli trigger payment.cancelled` runs a test payment and cancels it. `payment.succeeded` and
  `payment.failed` also need `--phone 07XXXXXXXX`, the phone that gets the payment prompt.
- `npx @senly/cli clocks create` makes a test clock. `clocks advance <clock>` moves its time, `clocks inspect <clock> --wait`
  waits until it is ready, and `clocks pay <clock>` simulates an M-PESA payment. `clocks outcomes add <clock> success,wrong_pin`
  queues the next payment outcomes. `--kind refund` or `--kind payout` queues them for the next refund or payout instead.
- `npx @senly/cli agents add` writes the Senly skill for coding agents, `agents list` shows which are set up, `agents remove`
  deletes the files, and `agents run "<task>"` hands a billing task to a coding agent.
- `npx @senly/cli telemetry status` shows whether anonymous usage telemetry is on. `telemetry disable` turns it
  off for the machine.
- `bunx @senly/studio ./src/billing.ts` opens Studio to inspect the data.

Docs: https://senly.app/docs
