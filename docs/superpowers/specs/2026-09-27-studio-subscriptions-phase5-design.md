# Studio Subscriptions (Phase 5, part 2) — Design

**Status:** Implemented (2026-09-27)
**Parent spec:** `docs/superpowers/specs/2026-09-08-senly-studio-design.md` (§ Resource model and pages, roadmap row 5)
**Pattern:** `docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md`

## Goal

Subscriptions, read and changed from Studio: a list, a detail with its
items, seats, invoices, payment intents and timeline, and the status
actions Cancel, Keep subscription, Pause and Resume.

Reads go through the booted instance's typed `internalAdapter`; writes go
through `senly.$api.subscriptions.*`, so validation, durable `events` rows,
audit rows and runtime events fire as they do for an API request.

## Non-goals

- **No create, item edits, discount or payment-method changes.** Studio
  offers only the four status actions.
- **No resume date on Pause.** The SDK resumes a subscription on its
  `resumes_at` since the follow-up fixes (§ E), but Studio's Pause dialog
  still offers no date.
- **No seat assign or revoke.** Seats are read-only here.
- **No immediate invoicing on Resume.** `ALWAYS_INVOICE` is never sent; it
  can charge the customer straight away.
- **Pause's invoice side effects** were a known gap at launch and are
  closed in § E.
- **audit_logs actor gap stays out of scope** (parent spec § two gaps).

## Rulings

1. **No Pause on a trial.** The SDK machine allows `PAUSE` only from
   `ACTIVE`; Studio does not offer it on `TRIALING`.
2. **Cancel at period end only for `ACTIVE` and `TRIALING`.** Only the
   renewal job (and, after SDK fix 2, the trial-end job) ends a subscription
   marked this way, and they handle only those statuses. On any other status
   the subscription would never end. The SDK enforces this (SDK fix 1).
3. **One module decides the actions.** `routes/subscriptions/actions.ts`
   exports `subscriptionActionsFor(status, cancelAtPeriodEnd)` returning
   `{ action, disabledReason }[]`, the shape invoices use.
4. **Copy never claims money moved.** "Credited to INV-…" appears only when
   the SDK's cancel answer carries a proration credit.

### Actions per status

| Status                             | `cancelAtPeriodEnd` false            | `cancelAtPeriodEnd` true |
| ---------------------------------- | ------------------------------------ | ------------------------ |
| `ACTIVE`                           | Cancel (at period end or now), Pause | Keep subscription, Pause |
| `TRIALING`                         | Cancel (at period end or now)        | Keep subscription        |
| `PAUSED`                           | Resume, Cancel now                   | Resume, Cancel now       |
| `PAST_DUE`, `UNPAID`, `INCOMPLETE` | Cancel now                           | Cancel now               |
| `CANCELED`, `INCOMPLETE_EXPIRED`   | none                                 | none                     |

Action names: `cancel` (dialog with both modes), `cancel_now` (immediate
only), `keep`, `pause`, `resume`.

## SDK change (`packages/senly`, `packages/machines`) — PR A

Seven fixes. Each gets a Docker-gated integration test that fails before
the fix and passes after.

1. **Period-end cancel checks status.** `cancelSubscription`'s
   `cancel_at_period_end` and `cancel_at` writes
   (`internal-adapter.ts:4597-4614`) gain a status predicate
   `status in (ACTIVE, TRIALING)` and return `null` on a miss, which the
   route turns into 409 `INVALID_STATUS_TRANSITION` like the immediate path.
   The cancel route refuses `cancel_at_period_end: true` on any other status
   with 400 `INVALID_STATUS_TRANSITION` before writing.
2. **Trial end honours `cancel_at_period_end`.** `handleSubscriptionTrialEnd`
   (`worker.ts:2770`) ends a `TRIALING` subscription marked to cancel at
   period end (status `CANCELED`, `ended_at`, `subscription.canceled` event,
   benefits revoked, as the renewal job does at `worker.ts:2642`) instead of
   activating it, invoicing and charging a period the customer cancelled.
   The test proves a trial marked to cancel ends when the trial is over and
   no renewal invoice is created.
3. **Cancel answers with its credit.** The cancel answer gains
   `proration_credit: { invoice_id, invoice_number, amount, currency } | null`,
   set when the immediate-cancel path wrote a
   "Cancellation proration credit" line. The adapter returns it; the response
   schema documents it; `null` for period-end cancels and zero credits.
4. **Keep works.** An update with `cancel_at_period_end: false` also clears
   `canceled_at` and `cancel_at`. An update that sets none of
   `payment_method_id`, `collection_method` or `items` neither resolves nor
   requires a payment method (today it fails `PAYMENT_METHOD_REQUIRED` on a
   `CHARGE_AUTOMATICALLY` subscription with no method and otherwise copies the
   customer's default method onto the row).
5. **Update on a canceled subscription is a coded error.**
   `updateSubscription`'s in-transaction check (`internal-adapter.ts:4147`)
   throws `CodedError` `SUBSCRIPTION_ALREADY_CANCELED`, which the update
   route maps to 400 instead of a 500.
6. **A trial cancelled now credits nothing.** The route check
   (`ensureCancellationProrationCreditSupported`) and the adapter compute a
   zero credit for a `TRIALING` subscription, so "Cancel now" on a trial
   with `prorate: true` succeeds instead of failing
   `PRORATION_CREDIT_NOT_SUPPORTED`.
7. **An incomplete subscription can be cancelled.** The machine gains
   `INCOMPLETE → CANCEL → CANCELED`; the adapter CAS already lists
   `INCOMPLETE`.

## Wire contract — PR C

`packages/studio/src/lanes/domain/contract.ts` extends as invoices did.

Ops: `subscriptions.list`, `subscriptions.get`, `subscriptions.cancel`,
`subscriptions.keep`, `subscriptions.pause`, `subscriptions.resume`.

Routes under `/api/studio/domain`:

- `GET /subscriptions`
- `GET /subscriptions/:id`
- `POST /subscriptions/:id/cancel`, body `{ atPeriodEnd: boolean, prorate: boolean }`
- `POST /subscriptions/:id/keep`, body `{}`
- `POST /subscriptions/:id/pause`, body `{ invoices: "draft" | "void" | "uncollectible" }`
- `POST /subscriptions/:id/resume`, body `{ billRestOfPeriod: boolean }`

SDK mapping:

- cancel → `subscriptions.cancel` with `{ cancel_at_period_end: atPeriodEnd, prorate: atPeriodEnd ? false : prorate }`.
- keep → `subscriptions.update` with `{ cancel_at_period_end: false }`.
- pause → `subscriptions.pause` with `pause_behavior` `KEEP_AS_DRAFT` / `VOID` / `MARK_UNCOLLECTIBLE`; never `resumes_at`.
- resume → `subscriptions.resume` with `{ proration_behavior: "CREATE_PRORATIONS" }` when `billRestOfPeriod`, else `{}`; never `ALWAYS_INVOICE`.

Shapes:

- **`SubscriptionSummary`** (list row and write answer): `id`,
  `customerId`, `customerName` (customer row, the customers list's rule),
  `status`, `plan` (first item: `productName`, `unitAmount`, `currency`,
  `interval`, `intervalCount`; `null` without items), `collectionMethod`,
  `cancelAtPeriodEnd`, `canceledAt`, `currentPeriodStart`,
  `currentPeriodEnd`, `trialEnd`, `createdAt`.
- **`SubscriptionFull`**: summary plus `trialStart`, `endedAt`, `pausedAt`,
  `resumesAt`, `daysUntilDue`.
- **`SubscriptionDetail`**: `{ subscription, items, invoices, paymentIntents, timeline }`.
  - `items[]`: `id`, `priceId`, `productId`, `productName`, `unitAmount`,
    `currency`, `interval`, `intervalCount`, `quantity`, `seats`
    `{ assigned: number, list: SeatSummary[] }` (assigned seats, first
    `DETAIL_RELATED_LIMIT`).
  - `invoices`: `InvoiceSummary[]` from `listInvoices` by `subscription_id`,
    first `DETAIL_RELATED_LIMIT`, newest first.
  - `paymentIntents`: `findPaymentIntentsBySubscription`, sorted newest first.
  - `timeline`: `listEvents` for `object_type: "subscription"`.
- **Cancel answer**: `{ subscription: SubscriptionSummary, credit: { invoiceId, invoiceNumber, amount, currency } | null }`.
  Keep, pause and resume answer `SubscriptionSummary`.
- **List:** `{ data, hasMore }`, limit default 25, max 100, mutually
  exclusive cursors, newest first. Filters: `status`, `customer` (the
  adapter's only two).
- **Units:** unix seconds become ISO strings; money stays minor units.
- **Writes:** journaled one line per rpc and refused in read-only mode.

## Error handling

New lane codes:

| Code                             | HTTP | From SDK                                                                                                         |
| -------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------- |
| `unknown_subscription`           | 404  | `SUBSCRIPTION_NOT_FOUND`, malformed `sub_` ids                                                                   |
| `subscription_status_changed`    | 409  | `INVALID_STATUS_TRANSITION`, `SUBSCRIPTION_ALREADY_PAUSED`, `SUBSCRIPTION_NOT_PAUSED`, `SUBSCRIPTION_NOT_ACTIVE` |
| `subscription_already_canceled`  | 409  | `SUBSCRIPTION_ALREADY_CANCELED`                                                                                  |
| `proration_credit_not_supported` | 400  | `PRORATION_CREDIT_NOT_SUPPORTED`                                                                                 |
| `payment_in_progress`            | 409  | `PAYMENT_IN_PROGRESS` (added in § E)                                                                             |

`subscription_status_changed` and `subscription_already_canceled` are stale
writes: the UI reloads the detail as invoices do. The credit error's copy
ends "Untick the credit and try again." `lib/domain-errors.ts` gains an
entry per code; `DomainErrorPanel`'s back-link switch gains `/subscriptions`.

## Surfaces (`packages/studio/ui`) — PR D

### List (`/subscriptions`)

Columns: customer (link), plan (product and price), status badge, current
period end, and a "Cancels at period end" note when set. Filters: status
and customer, kept in the URL with self-healing search params that fall
back to defaults on invalid hand-edited values. Page sizes 25, 50, 100 and
the loading skeleton are copied from invoices. The row links to the detail.

### Detail (`/subscriptions/:id`)

- **Heading:** the subscription id, `tabIndex={-1}`; focus lands on it after
  any action (success or stale error), as the invoice heading does.
- **Cards:** Subscription (status, customer link, collection method,
  period, trial, cancel/pause stamps, actions), Items, Seats, Invoices
  (links to `/invoices/$id`), Payment intents, Timeline.

### Dialogs

- **Cancel** (`cancel`): radio "At period end" (default) / "Now". "Now"
  shows the checkbox "Credit unused time to the latest unpaid invoice",
  unticked. Success toast names the credited invoice only when the answer
  carries `credit`.
- **Cancel now** (`cancel_now`): immediate only, same credit checkbox.
- **Keep subscription**: confirms clearing the scheduled cancel.
- **Pause**: radio "Hold open invoices until resumed" (default) / "Void open
  invoices" / "Mark open invoices uncollectible". Void and uncollectible
  each show a one-line warning that the change cannot be undone.
- **Resume**: checkbox "Add the rest of this period to the next invoice",
  unticked.

### Links and shell

- The customer detail's Subscriptions rows and the invoice detail's
  Subscription field link to `/subscriptions/$id`.
- `ui/tests/customer-detail-phase3.test.ts:17-25`, which pins the explorer
  link, is rewritten for the route.
- `shell/nav.ts`: Subscriptions drops `phase: 5` for `to: "/subscriptions"`;
  `router.tsx` registers the list and detail routes.

## Fixture data (`apps/studio-fixture`) — PR B

- One `subscription_items` row per subscription on a recurring monthly
  price. Subs 3 (Hardware Reader) and 6 (Onboarding Workshop) have one-time
  products; their items use recurring monthly prices instead (Support
  monthly for 3, Scale monthly for 6). `metadata` is left as it is.
- Quantity is `metadata.seats`.
- Assigned `subscription_seats` on subs 0–2, never more than the item's
  quantity.
- `subscription_items` and `subscription_seats` join `SEEDED_TABLES`; the
  README counts update.
- A seed test checks the counts, that every item's price is `RECURRING`,
  and that assigned seats never exceed quantity.

## Testing strategy

- **SDK (A):** one Docker-gated test per fix, failing before, passing after.
- **Fixture (B):** the seed test above.
- **Lane (C):** contract (ids, query encode/decode, bodies), mapping (SDK
  error codes, body translation, summary mapping), routes (recording lane,
  read-only refusal, journal). A live smoke run against the fixture drives
  every action on a status that allows it and checks the row with psql.
- **Pages (D):** pure tests for `subscriptionActionsFor` and the search
  schema. The UI is checked by driving the running Studio in the browser
  (no new browser suite): bounding boxes, verbatim copy, both themes, and the
  server-side row after each write.

## Delivery

One PR per unit to `dev`:

- **A. SDK fixes.**
- **B. Fixture items and seats.**
- **C. Server lane.** Write tests and the live smoke need A and B.
- **D. Pages, links and nav.** Follows C.

Each PR fills its As-built block here and the parent spec's roadmap note.

## As built

### A. SDK

Shipped as designed in `packages/senly` and `packages/machines`, one
commit per fix, each with a Docker-gated test that failed before it
(`tests/api/routes/subscriptions/subscription-actions.integration.test.ts`,
`tests/queue/subscription-trial-end.integration.test.ts`, and the machine
test in `packages/machines/tests/subscription`):

- **Period-end cancel checks status.** `POST /subscriptions/:id/cancel` with
  `cancel_at_period_end: true` (the default) on anything but `ACTIVE` or
  `TRIALING` answers 400 `INVALID_STATUS_TRANSITION` and writes nothing. A
  `CANCELED` row still answers `SUBSCRIPTION_ALREADY_CANCELED` first, from
  the machine. The adapter's `cancel_at_period_end` and `cancel_at` writes
  carry `status in (ACTIVE, TRIALING)` and return `null` on a miss, which
  the route answers with 409 `INVALID_STATUS_TRANSITION` and no event row.
- **Trial end honours the mark.** `handleSubscriptionTrialEnd` hands a
  `TRIALING` row with `cancel_at_period_end` to `endScheduledCancellation`
  in `src/queue/workers/worker.ts`, the helper the renewal job now uses too:
  immediate cancel (`CANCELED`, `ended_at`), a `subscription.canceled`
  event row, audit and runtime event, and subscription benefits revoked. No
  period rollover, no invoice, no renewal scheduled, no email.
- **Cancel answers with its credit.** The adapter returns
  `SubscriptionResponse & { proration_credit }`; `proration_credit` is
  `{ invoice_id: "in_…", invoice_number, amount, currency }` with `amount`
  the positive minor units written on the "Cancellation proration credit"
  line, and `null` for period-end cancels, `prorate: false` and zero
  credits. `subscriptionCancelResponseSchema` (2026-08-27) is now the full
  subscription plus `proration_credit`, and the cancel route's 200 points at
  it (`$ref: SubscriptionCancelResponse`), so the answer is parsed through
  it like other `$ref` answers. Only the HTTP answer carries the field: the
  route and the workers strip it before the `subscription.canceled` event
  row, the audit row and the runtime event, which describe the plain
  subscription.
- **Keep works.** `PUT /subscriptions/:id` with `cancel_at_period_end: false`
  also writes `canceled_at` and `cancel_at` to `null` and lists both in
  `previous_attributes`. Only an update that sets `payment_method_id`,
  `collection_method` or `items` resolves a payment method (explicit, then
  the row's, then the customer's default) and can fail
  `PAYMENT_METHOD_REQUIRED`; the route and the adapter check the same rule.
- **Update on a canceled row is coded.** The adapter throws `CodedError`
  `SUBSCRIPTION_ALREADY_CANCELED`; `mapSubscriptionRouteError` maps it to
  400, and the update route now rethrows the mapped error as cancel does.
- **A trial cancelled now credits nothing.** The route's
  `calculateSubscriptionProrationCredit` and the adapter's single
  `requestedCredit` are 0 for `TRIALING`, so `prorate: true` succeeds, writes
  no credit line and answers `proration_credit: null`.
- **Incomplete can be cancelled.** The machine has `INCOMPLETE → CANCEL →
CANCELED`; cancel now on an `INCOMPLETE` row ends it.

Known gaps, not changed here:

- A period-end cancel is refused (400) on `PAST_DUE`, `UNPAID`, `PAUSED`
  and `INCOMPLETE`. Before, the mark stayed on the row and did nothing
  until the subscription became `ACTIVE` again, when the next renewal ended
  it. A caller who wants that now has to wait for the recovery, or cancel
  immediately.

The other gaps recorded here at launch are closed in § E.

### B. Fixture

Shipped as designed in `apps/studio-fixture/src/seed.ts`:

- `subscription_items`: one row per subscription (uuid family 19), price
  from `SUBSCRIPTION_ITEM_PRICES` — Starter, Growth, Scale, Support,
  Support, Usage credits, Scale, Enterprise, Starter, Growth monthly for
  subs 0–9. Every one is `RECURRING`, `MONTH`, interval 1; `quantity` is
  `metadata.seats` (`1 + i % 4`); `meter_id` is null because no seeded
  price is `METERED`. `created_at`/`updated_at` match the subscription's.
- `subscription_seats`: subs 0–2 have every seat `ASSIGNED` (1, 2 and 3
  rows, uuid family 20), `external_seat_id` `user_<i>_<n>`, `assigned_at`
  one day apart from the subscription's creation.
- `invoice_line_items.subscription_item_id` points at the item when the
  line bills the item's price and quantity on that subscription's invoice,
  as the SDK writes item lines: 6 lines, on INV-1001, 1002, 1003, 1005,
  1009 and 1010. INV-1004 (Hardware Reader) and INV-1007 (Onboarding
  Workshop) bill one-time prices; INV-1006 (Usage ×1,500 against 2) and
  INV-1008 (Enterprise ×1 against 4) differ in quantity; they and the
  second lines on INV-1008 and INV-1009 stay unlinked.
- Both tables join `SEEDED_TABLES` after `subscriptions`; the seed prints
  10 items and 6 seats and the README counts match.
- `packages/studio/tests/fixture-subscription-items.test.ts` runs the seed
  and checks the counts, one monthly recurring item per subscription sized
  to its seats, assigned seats never above quantity, and that every linked
  line points at its own subscription's item at the item's price and
  quantity.

### C. Server lane

Shipped in `packages/studio/src/lanes/domain` (`contract.ts`, `errors.ts`,
`read.ts`, `write.ts`, `index.ts`):

- Routes under `/api/studio/domain`: `GET /subscriptions`,
  `GET /subscriptions/:id` and
  `POST /subscriptions/:id/cancel|keep|pause|resume`, every one answering 200.
  No create, update or item route. Ops `subscriptions.list|get|cancel|keep|pause|resume`
  are journaled one line per rpc, and a read-only connector refuses each
  action with 403 `read_only`.
- Reads go through the internal adapter. The list forwards `status` and
  `customer` to `listSubscriptions`. The plan is the first item by
  `created_at` (then id), because the finders answer items in no stated
  order. Customer names use the invoices' finder and rule. Product names are
  read from the `products` rows (`DomainWhere` gained `in`), not through
  `findProductsByIds`, so a product soft-deleted after the sale is still
  named. The detail adds every item in the same order with its price. Each
  item carries `seats.assigned` from `countAssignedSubscriptionSeats` and
  its newest `DETAIL_RELATED_LIMIT` `ASSIGNED` seats. It also carries the
  subscription's newest invoices (`listInvoices` by `subscription_id`), its
  payment intents sorted newest first and capped, and its `subscription`
  events.
- Writes go through `$api.subscriptions.cancel|update|pause|resume`. Bodies
  are parsed with the contract's input schemas and rebuilt, so only these
  are sent. Cancel sends `{ cancel_at_period_end, prorate }` with
  `prorate: false` whenever `atPeriodEnd`. Keep sends `update` with
  `{ cancel_at_period_end: false }`. Pause sends only `pause_behavior`, and
  resume sends `{ proration_behavior: "CREATE_PRORATIONS" }` or `{}`. A
  body field outside the schema, such as `resumes_at` or `ALWAYS_INVOICE`,
  is dropped. Every answer is the row read again after the write
  (`readSubscriptionSummary`), because the callables do not name the
  customer or the product. Cancel's `credit` is `proration_credit` in
  camelCase, or null when the SDK answers null or leaves the field out.
- Codes: `unknown_subscription` (404, also for malformed `sub_` ids, before
  any callable) from `SUBSCRIPTION_NOT_FOUND`;
  `subscription_status_changed` (409) from `INVALID_STATUS_TRANSITION`,
  `SUBSCRIPTION_ALREADY_PAUSED`, `SUBSCRIPTION_NOT_PAUSED` and
  `SUBSCRIPTION_NOT_ACTIVE`; `subscription_already_canceled` (409);
  `proration_credit_not_supported` (400); `payment_in_progress` (409) from
  `PAYMENT_IN_PROGRESS`. `toInvoiceDomainError` and
  `toSubscriptionDomainError` share one recode over their own tables. A
  bad body is `invalid_input` and never reaches the SDK.
- Tests: `domain-subscriptions-mapping`, `domain-reads-subscriptions`
  (Docker), `domain-writes-subscriptions` (exact SDK bodies with fake
  callables, plus every action against a real instance through Docker) and
  `domain-routes-subscriptions`. The Docker cases for the credit, keep
  without a payment method, cancel now on `INCOMPLETE` and on a trial with
  `prorate`, and period-end cancel on `PAST_DUE` fail against the SDK before
  PR A.

Known gaps, not changed here:

- The fixture's periods ended in January 2026, so a cancel now against it
  credits nothing; the credit path is covered by the Docker test only.

The other gaps recorded here at launch are closed in § E.

### D. Pages

Shipped as designed in `packages/studio/ui`: the Subscriptions list and
detail and the Cancel, Cancel now, Keep subscription, Pause and Resume
dialogs. The nav's Subscriptions entry is live, and a customer's
subscriptions card and an invoice's Subscription field link to the detail.
These are the deviations, the code winning over the design:

- **One write hook for invoices and subscriptions.** `useDomainWrite`
  (`lib/queries.ts`) takes the stale check: `isStaleSubscriptionWrite`
  treats `subscription_status_changed` and `subscription_already_canceled`
  as "the subscription moved on", so the lane root is invalidated and the
  dialog closes. `proration_credit_not_supported` keeps the dialog open with
  the credit still ticked. After a success or a stale refusal, focus lands
  on the page heading (the subscription id).
- **Actions sit in the Subscription card's header**, the card they act on,
  rather than beside the page heading as on invoices. On a read-only
  connector each stays focusable and is named
  `<action> — unavailable, this connector is read-only`.
- **Every dialog dismisses with "Close"**: beside "Cancel subscription",
  "Cancel" would read as the action itself. The confirm button stays
  focusable while the write runs.
- **Cursors are held to the `sub_` id shape.** A URL carrying both cursors
  heals to `starting_after` in the search schema, so the pager and the
  query read the same one. Invoices check neither.
- **No resume date is shown.** `resumesAt` is left off the detail because
  nothing resumes a subscription on it. `canceledAt` reads "Cancel
  requested", since a scheduled cancel stamps it too.
- **The period-end note follows the status.** `cancelsAtPeriodEnd`
  (`routes/subscriptions/actions.ts`) hides "Cancels at period end" on a
  `CANCELED` or `INCOMPLETE_EXPIRED` subscription, where the SDK leaves the
  flag set.
- **Shared cards.** The Payment intents and Timeline cards moved to
  `components/related-cards.tsx`, used by the invoice and subscription
  details. A customer's related rows all have their own screen now, so the
  database-explorer fallback in `customers/detail.tsx` is gone.
- Status badges use the shared `statusTone`, so Canceled reads in the
  destructive tone, as on the customer's subscriptions card.

The gaps shared with the invoice pages at launch are closed in § E.

### E. Follow-up fixes

- **Cancel now on an incomplete subscription** voids its `DRAFT` and `OPEN`
  invoices through the invoice void logic (`invoice.voided` events, audit
  rows) and cancels their `REQUIRES_CONFIRMATION` and `FAILED` payment
  intents in the same transaction. While an intent is `PROCESSING` or
  `REQUIRES_ACTION` it answers 409 `PAYMENT_IN_PROGRESS` and writes nothing,
  because a late M-Pesa success on a cancelled intent would go unrecorded;
  the cancel job retries in that case. Such a cancel credits nothing, like a
  trial.
- **`PUT /subscriptions/:id` with `cancel_at_period_end: true`** stamps
  `canceled_at` like the cancel route.
- **The subscription cancel job** fails (no retry) instead of finishing
  silently when the status refuses the cancel.
- **The proration credit** takes the invoice row lock and re-sums the
  invoice, so a concurrent line write cannot overwrite its totals.
- **Pause with Void or Mark uncollectible** changes invoices through the
  invoice logic, with events and audit rows; Void cancels unconfirmed
  payment intents and answers 409 `PAYMENT_IN_PROGRESS` while one is in
  flight.
- **Pause with Hold** (`KEEP_AS_DRAFT`) leaves invoices as they are. Finalize,
  auto-charge and the dunning and auto-finalize sweeps skip invoices of a
  `PAUSED` subscription. On resume, open `SEND_INVOICE` invoices have their
  due date and next attempt moved forward by the time spent paused, and
  collection is re-queued from one read of the invoices.
- **`resumes_at` is acted on.** Pause refuses a date in the past, and a
  resume sweep resumes due subscriptions (`SYSTEM` audit, no proration).
- **Resume billing.** A resume before `current_period_end` bills the rest of
  the period only when neither the period's cycle invoice nor an earlier
  resume proration already covers it. A resume at or after
  `current_period_end` starts a new period `[now, now + interval)` and bills
  it through the renewal path, including the metered usage since the old
  period start (none for a paused trial); a renewal job queued for the old
  period end no longer advances it again.
- **Repeat resumes.** A resume that adds the rest of the period to the next
  invoice records that period in the internal column
  `subscriptions.resume_prorated_period_end` (never in the API or merchant
  metadata), so a later resume in the same period adds nothing.
- **Update proration.** An always-invoice proration invoice from
  `PUT /subscriptions/:id` covers from the time of the change to the period
  end, so it no longer collides with the period's cycle invoice; an update
  that only replaces items works on a subscription with no payment method.
- **Lane:** a write whose read-back fails answers from the SDK's own response
  instead of `domain_unavailable`.
- **Pages:** the customer filter shows the customer's name after a reload;
  a cursor URL without a page number shows only the count ("Showing 5");
  list toolbars keep icon buttons on a row with a control and line up with
  the table on phones; a read-only connector says so in the shell banner;
  payment intent statuses use the payment intents pages' labels everywhere.
- **Keep on a canceled subscription.** The update route's
  `ensureSubscriptionModifiable` answers 400 `SUBSCRIPTION_ALREADY_CANCELED`
  for a `CANCELED` row, so the lane answers `subscription_already_canceled`
  instead of `subscription_status_changed`. Other statuses outside `ACTIVE`
  and `TRIALING` still answer `SUBSCRIPTION_NOT_ACTIVE`.
- **`payment_in_progress` (409)** is the lane code for the SDK's
  `PAYMENT_IN_PROGRESS`, which reached the page as `invalid_input`. It is a
  stale write: an in-flight first payment can turn an `INCOMPLETE`
  subscription `ACTIVE`, so the page closes the dialog and reloads rather
  than invite the same action again.
- **`@senly/ui`:** checkbox, radio, switch, slider thumb and text-entry
  controls draw a 3:1 edge (`border-strong`); an invalid text field adds a
  1px destructive ring; disabled checkbox, radio and switch dim.
