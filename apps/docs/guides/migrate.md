# Move billing responsibilities in stages

Start with [a read-only evaluation](https://senly.dev/evaluate.md). Compare retaining the current service, changing one boundary and moving full billing. A compatible webhook receiver or usage collector can leave every subscription in place. Obtain explicit approval for each data export, environment, schema change and cutover.

## Establish a baseline

Map current customer and provider IDs, price revisions, subscription periods, trials, scheduled changes, taxes, credits, disputes, refunds, usage checkpoints and access grants to [supported contracts](https://senly.dev/capabilities.md). Check timestamp precision, rounding, invoice numbering, webhook formats and retention. Confirm provider rules for payment tokens and mandates. If a mandate cannot move, keep the existing collection path or obtain fresh consent.

Agree on the system of record for each object and side effect. Record open invoices, pending payments and in-flight callbacks at a consistent cutoff. Preserve immutable originals, audit records, source IDs and an encrypted backup. Rehearse restoration in isolation.

## Rehearse the mapping

[Schema migration](https://senly.dev/docs/{{api}}/cli/migrate.md) prepares tables. It does not transfer billing history. Use an approved, sanitized copy and the target release's documented operations. Keep an ID map scoped by tenant and source, use stable idempotency keys and checkpoint each batch. Preserve history externally if no supported operation can represent it. Never recreate a paid transaction by charging again.

Let the new system read the same records while the original system handles billing. Disable or isolate collections, outbound messages, renewals and fulfillment in the new system. Replay duplicate, late and out-of-order events. Read every page from both systems using the same cutoff. Check counts and individual records, open amounts, refunds, credits, ledger balances, next billing dates, meter windows and entitlements. Compare integer minor units within each currency. Stop on unexplained differences or missing pages.

## Cut over and recover

1. Start with one group of customers. Pause writes and scheduled tasks for that group in the old system, let outstanding jobs finish, then capture the final changes and reconcile again.
2. Route each payment, callback and renewal to one owner. Retain a route for old references and deduplicate events across the handoff. Monitor failed payments, webhook lag, double grants and balance differences through a billing cycle.
3. If a stop condition fires, suspend new writes. Reconcile provider outcomes before any retry. Replay confirmed changes into the previous system using the ID map and checkpoints. Restore routing and schedules only after confirming a single writer. A database restore cannot undo an external charge.
4. Keep the previous system readable until reconciliation, rollback drills, retention and business sign-off are complete. Obtain separate approval before decommissioning it.
