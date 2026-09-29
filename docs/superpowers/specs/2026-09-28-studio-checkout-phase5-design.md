# Studio Checkout (Phase 5, part 3) — Design

**Status:** Approved (2026-09-28)
**Parent spec:** `docs/superpowers/specs/2026-09-08-senly-studio-design.md` (§ Resource model and pages, § E Domain vs database operations, roadmap row 5)
**Pattern:** `docs/superpowers/specs/2026-09-27-studio-subscriptions-phase5-design.md`

## Goal

Checkout sessions, read and changed from Studio: a list, a detail with its
line items, linked payment intent and timeline, an Expire action, and a
"New checkout session" sheet that creates a payment-mode session and hands
back its shareable link.

Reads go through the booted instance's typed `internalAdapter`; writes go
through `senly.$api.checkout.sessions.*`, so validation, idempotency,
durable `events` rows, audit rows and runtime events fire as they do for an
API request.

## Non-goals

- **No subscription-mode create.** A `SUBSCRIPTION` session never creates a
  subscription today (`subscription_id` is never set), so Studio only
  creates `PAYMENT` sessions. Subscription-mode sessions still list and
  show.
- **No completing a session.** Only the agents route links a payment intent
  to a session; a normal session cannot complete. Studio does not add a
  path.
- **No expiry sweep.** Nothing expires an `OPEN` session past `expires_at`.
  Studio labels such sessions "Past expiry" and offers Expire; it does not
  add a job.
- **No payment method on create.** The SDK validates `payment_method_id`
  but never stores it.
- **The same idempotency-header bug in payment-intent create/confirm and
  refund create** (`ctx.request?.headers`) is not fixed here; only checkout
  create is, because Studio calls it.
- **audit_logs actor gap stays out of scope** (parent spec § two gaps).

## Rulings

1. **Payment mode only on create.** The lane always sends
   `mode: "PAYMENT"`; the price picker lists only active `ONE_TIME` prices.
2. **Expire is palette-only on the keyboard.** It cannot be undone, so it
   gets a button and a ⌘K entry ("Expire session…") that opens the same
   confirmation, and no single key.
3. **The UI owns the idempotency key.** It mints a key when the sheet opens
   and a new one whenever the form changes, so a double submit of the same
   form sends one key and creates one session, and an edited form never
   collides with the previous attempt's request hash.
4. **Copy never claims money moved.** "Paid" appears only when the linked
   payment intent is `SUCCEEDED`.

## SDK change (`packages/senly`) — PR A

Two fixes in `packages/senly/src/api/routes/checkout-sessions/index.ts`.
Each gets a Docker-gated integration test that fails before the fix and
passes after.

1. **Mode checks use the enum.** The create handler compares `mode` with
   `"payment"` and `"subscription"` (L406, L415, L486), but the zod schema
   only accepts `PAYMENT` and `SUBSCRIPTION`. The comparisons become
   `CheckoutSessionMode.PAYMENT` / `CheckoutSessionMode.SUBSCRIPTION`, so:
   - a recurring or metered price in a `PAYMENT` session answers 400
     `PRICE_TYPE_MISMATCH`, and a one-time price in a `SUBSCRIPTION` session
     does too;
   - a `PAYMENT` session's `metadata._senly_benefit_ids` carries the
     products' benefit ids, so the worker grants them when the session
     completes (it skips its own lookup whenever the array is present).

   The OpenAPI request body's `mode` enum (L137) changes to
   `["PAYMENT", "SUBSCRIPTION"]` to match the schema and the example.

2. **The idempotency key is read with `ctx.getHeader("idempotency-key")`**
   (L450). better-call only sets `ctx.request` when a `Request` is passed;
   an SDK callable invoked with `headers` has none, so today every callable
   create fails `IDEMPOTENCY_KEY_REQUIRED`. HTTP behaviour is unchanged.

## Fixture data (`apps/studio-fixture`) — PR B

About twelve `checkout_sessions` rows, each with line items on active
`ONE_TIME` prices, written with the seed's fixed clock and index-derived ids:

- `OPEN`, `expires_at` in the future; some with a checkout link
  (`public_token`, `checkout_path`, `checkout_url`), some without.
- `OPEN` with `expires_at` in the past (the unswept case real data has).
- `EXPIRED`.
- `COMPLETE`, with `payment_intent_id` pointing at a seeded `SUCCEEDED`
  intent of the same customer, and `completed_at` set.
- One `SUBSCRIPTION`-mode `OPEN` session on a recurring price, for display.

`checkout_sessions` and `checkout_session_line_items` join `SEEDED_TABLES`;
the README counts update. A seed test checks the counts, that every
`COMPLETE` session has a payment intent and `completed_at`, and that every
`PAYMENT` session's line items use `ONE_TIME` prices.

## Wire contract — PR C

`packages/studio/src/lanes/domain/contract.ts` extends as subscriptions did.

Ops: `checkout_sessions.list`, `checkout_sessions.get`,
`checkout_sessions.create`, `checkout_sessions.expire`.

Routes under `/api/studio/domain`:

- `GET /checkout-sessions`
- `GET /checkout-sessions/:id`
- `POST /checkout-sessions` (201, what `POST /checkout/sessions` answers)
- `POST /checkout-sessions/:id/expire`, body `{}`

SDK mapping:

- list → `internalAdapter.listCheckoutSessions` with `customer_id` and
  `status`; get → `internalAdapter.findCheckoutSessionById`. Prices are read
  once per distinct `price_id` on the page to fill product names and
  amounts.
- create → `$api.checkout.sessions.create` with
  `{ mode: "PAYMENT", customer_id, line_items, success_url, cancel_url }`,
  plus `checkout: { base_url: linkBaseUrl }` only when `linkBaseUrl` is set,
  and `headers: { "idempotency-key": idempotencyKey }`.
- expire → `$api.checkout.sessions.expire`.

Create body: `{ customerId, lineItems: [{ priceId, quantity }], successPath,
cancelPath, linkBaseUrl?, idempotencyKey }`. `lineItems` has at least one
row; `quantity` is an integer ≥ 1; both paths start with a single `/`;
`linkBaseUrl` is an absolute `http(s)` URL.

Shapes:

- **`CheckoutSessionSummary`** (list row and write answer): `id`,
  `customerId`, `customerName` (customer row, the customers list's rule),
  `customerEmail`, `mode`, `status`, `pastExpiry` (`OPEN` and `expiresAt`
  before now), `amount` (sum of `unitAmount × quantity`), `currency`,
  `itemCount`, `linkUrl`, `paymentIntentId`, `subscriptionId`, `expiresAt`,
  `completedAt`, `createdAt`.
- **`CheckoutSessionDetail`**: `{ session, successPath, cancelPath,
metadata, lineItems, paymentIntent, timeline }`.
  - `lineItems[]`: `priceId`, `productId`, `productName`, `unitAmount`,
    `currency`, `quantity`, `amount`.
  - `paymentIntent`: the existing `PaymentIntentSummary`, or `null`.
  - `timeline`: `listEvents` for `object_type: "checkout_session"`, first
    `DETAIL_RELATED_LIMIT`.
- **List:** `{ data, hasMore }`, limit default 25, max 100, mutually
  exclusive cursors, newest first. Filters: `status`, `customer`.
- **Units:** unix seconds become ISO strings; money stays minor units.
- **Writes:** journaled one line per rpc and refused in read-only mode.

## Error handling

New lane codes:

| Code                          | HTTP | From SDK                                                                           |
| ----------------------------- | ---- | ---------------------------------------------------------------------------------- |
| `unknown_checkout_session`    | 404  | `CHECKOUT_SESSION_NOT_FOUND`, malformed `cs_` ids                                  |
| `checkout_session_not_open`   | 409  | `SESSION_NOT_OPEN`                                                                 |
| `checkout_create_in_progress` | 409  | idempotency "in progress" (the same key is still running)                          |
| `invalid_input` (existing)    | 400  | `CUSTOMER_NOT_FOUND`, `PRICE_NOT_FOUND`, `PRICE_NOT_ACTIVE`, `PRICE_TYPE_MISMATCH` |

`checkout_session_not_open` is a stale write: the UI reloads the detail as
invoices do. `invalid_input` from create carries the SDK's message.
`lib/domain-errors.ts` gains an entry per new code; `DomainErrorPanel`'s
back-link switch gains `/checkout-sessions`.

## Surfaces (`packages/studio/ui`) — PR D

### List (`/checkout-sessions`)

Columns: customer (link), amount, status badge, created, expires. An `OPEN`
session with `pastExpiry` shows a "Past expiry" note beside its badge; a
`SUBSCRIPTION` session shows a "Subscription" badge. Filters: status and
customer, kept in the URL with self-healing search params that fall back to
defaults on invalid hand-edited values. Page sizes 25, 50, 100 and the
loading skeleton are copied from invoices. The header has a "New session"
button. Keys: J, K, Enter and N (`useListHotkeys`); no `/`, since the list
has no search box.

### Detail (`/checkout-sessions/:id`)

- **Heading:** the session id, `tabIndex={-1}`; focus lands on it after
  Expire (success or stale error).
- **Cards:** Session (status, mode, customer link, amount, created, expires,
  completed, success and cancel paths, and the checkout link with a Copy
  button or "No shareable link"), Line items (product link, unit price,
  quantity, amount), Payment intent (only when linked: link to
  `/payment-intents/$id` and its status), Timeline.
- **Expire:** shown on `OPEN` sessions only, button plus the ⌘K entry
  "Expire session…". Dialog: "Expire this session? Its checkout link stops
  working. This can't be undone."

### Create sheet ("New checkout session")

- Customer: `CustomerSelect`.
- Line items: one or more rows of price and quantity, with add and remove.
  `LinePricePicker` gains a filter so it lists only active `ONE_TIME`
  prices.
- Success path, default `/checkout/success`; cancel path, default
  `/checkout/cancel`.
- Checkout link base URL, optional; hint "Leave empty for no shareable
  link."
- On success: navigate to the new detail; toast "Checkout session created"
  with a Copy link action when the session has a link.

### Links and shell

- `shell/nav.ts`: Checkout drops `phase: 5` for
  `to: "/checkout-sessions"` and `goKey: "O"`; `router.tsx` registers the
  list and detail routes.
- The customer detail gains a "Checkout sessions" link to
  `/checkout-sessions?customer=<id>`.

## Testing strategy

- **SDK (A):** one Docker-gated test per fix, failing before, passing
  after: a `PAYMENT` session with a recurring price answers
  `PRICE_TYPE_MISMATCH`; a `PAYMENT` session on a product with a benefit
  stores its id; a callable create with `headers` succeeds and a replay with
  the same key returns the same session.
- **Fixture (B):** the seed test above.
- **Lane (C):** contract (ids, query encode/decode, create body), mapping
  (SDK error codes, body translation, summary and amount mapping, past
  expiry), routes (recording lane, read-only refusal, journal). A live smoke
  run against the fixture creates a session and expires one, and checks
  both rows with psql.
- **Pages (D):** pure tests for the search schema and the create-form
  parser. The UI is checked by driving the running Studio in the browser
  (no new browser suite): bounding boxes, verbatim copy, both themes, and
  the server-side row after Create and Expire.

## Delivery

One PR per unit to `dev`:

- **A. SDK fixes.**
- **B. Fixture sessions.**
- **C. Server lane.** Write tests and the live smoke need A and B.
- **D. Pages, links and nav.** Follows C.

Each PR fills its As-built block here and the parent spec's roadmap note.

## As built

### A. SDK

`createCheckoutSession` compares `mode` with `CheckoutSessionMode`, so the
`PRICE_TYPE_MISMATCH` checks run, `PAYMENT` sessions store `_senly_benefit_ids`,
and the OpenAPI `mode` enum is uppercase. It reads the idempotency key with
`ctx.getHeader` and falls back to `ctx.request?.headers`, because
`toPaymentEndpoints` always sets `headers`, so `getHeader` alone never reaches
a passed `Request`. `$api.checkout.sessions.create` with `headers` works and
replays by key, and a callable create that passes the key on its request
still works. Five Docker-gated tests in `checkout-session-create.integration.test.ts`.
The same `ctx.request` header read in payment-intents and refunds create is left as is.

### B. Fixture

Branch `chore/fixture-checkout-sessions`. `seed.ts` writes 12
`checkout_sessions` and 14 `checkout_session_line_items`; both tables join
`SEEDED_TABLES` after `payment_intents`, and the README summary shows the new
counts.

- `PAYMENT` `OPEN`, `expires_at` in the future: 5 (3 with a link, 2 without).
  "Future" is a fixed 2099-01-05, so these sessions stay open for decades.
- `PAYMENT` `OPEN` past `expires_at`: 2 (one with a link, one without).
- `PAYMENT` `EXPIRED`: 2 (one with a link, one without).
- `PAYMENT` `COMPLETE`: 2, on `SUCCEEDED` intents 57 and 56. Each session takes
  its intent's customer, and its `completed_at` is the intent's
  `completed_at`. Neither intent pays an invoice, has a refund or belongs to
  a subscription.
- `SUBSCRIPTION` `OPEN`: 1, on `GROWTH_MONTHLY` (recurring), for display only.

`PAYMENT` lines use only the two active `ONE_TIME` prices, `READER_PRICE`
(850,000) and `WORKSHOP_PRICE` (2,500,000). Linked sessions carry
`cs_pub_<id hex>`, `/checkout/<token>` and `https://pay.acme.test<path>`.
`agent_order_id` and `subscription_id` stay null. Each `customer_email`
matches its customer's email through a shared `customerEmail` helper, which
`seedCustomers` now uses too. The line-item id sequence is moved past the
seeded ids. Session ids rise with `created_at`, so the SDK's list, which
sorts by id descending, reads newest first.
`packages/studio/tests/fixture-checkout-sessions.test.ts` covers the
status/expiry/link mix, the COMPLETE-to-intent links, the price types, the
emails, the sequence and the id order.

Known gap: a COMPLETE session's total does not equal its intent's amount.
Both sessions bill one `READER_PRICE` (850,000). Intent 57 is 987,500 and
intent 56 is 950,000. The only free-standing `SUCCEEDED` intent at 850,000
is 22, and it pays INV-1009.

### C. Server lane

Branch `feat/studio-checkout-lane`, with A and B merged in. `contract.ts` has
the checkout shapes, the four `checkout_sessions.*` ops and three new codes:
`unknown_checkout_session` (404), `checkout_session_not_open` (409) and
`checkout_create_in_progress` (409). Each code has its `LANE_COPY` entry.
`toCheckoutSessionDomainError` maps SDK codes to lane codes. A replay whose
first attempt is still running (`IDEMPOTENCY_IN_PROGRESS`) becomes the in-progress
code. Customer and price refusals become `invalid_input`.

Reads go through `internalAdapter`. Prices come from one
`adapter.findMany` on `prices` per page, archived rows included, so a
session keeps its totals after its price is archived. `pastExpiry` is
computed with the lane clock. The detail adds the priced lines, the linked
payment intent and the `checkout_session` events. The single-session finder
returns no lines, so they are read beside it and ordered by id.

Writes go through `$api.checkout.sessions.create|expire`. Create always
sends `mode: "PAYMENT"` and the form's key as the `idempotency-key` header.
It adds `checkout.base_url` only when a link base is given. Both writes
answer with the row read back after the write, with no fallback: a retry
replays the same session, or answers `checkout_session_not_open`.
`DomainWriteCallable` accepts `headers`. Routes: `GET`/`POST
/checkout-sessions` (create answers 201), `GET /checkout-sessions/:id` and
`POST /checkout-sessions/:id/expire`. There is no complete route.

Tests: `domain-checkout-contract`, `domain-checkout-mapping`,
`domain-routes-checkout`, and `domain-writes-checkout`. The last has a
pure half and a Docker half, which fails against the SDK as it was before
A. `domain-writes-checkout` and B's `fixture-checkout-sessions` import
the shared Postgres harness, so both are left out of the composite
`tsconfig.json`, as the other harness suites are. The live smoke against
the fixture passed every step: replay by key, expire and its events, 409
on a closed session, `SUCCEEDED` on a complete session's intent, and 400 on
a recurring price.

### D. Pages

Branch `feat/studio-checkout-pages`, with the lane merged in. Shipped in
`packages/studio/ui`: the Checkout sessions list and detail, Expire, and the
"New checkout session" sheet. The nav's Checkout entry is live on G then O,
and a customer's detail links to its sessions from the meta row, because the
head already holds three actions. These are the deviations, the code winning
over the design:

- **Expire is palette-only for the keyboard.** The Session card head has an
  outline "Expire session" button on `OPEN` sessions, and ⌘K has "Expire
  session…", with no single key. `checkout_session_not_open` is the only
  stale code: it drops the lane root and closes the dialog. After a success
  or a stale refusal, focus lands on the heading (the session id). A cancel
  also lands there when the element that opened the dialog is gone or is the
  body, as it is after the palette.
- **The UI mints the idempotency key.** The sheet mints it on open and again
  on every edit, so a double submit sends one key and replays one create,
  while an edited form never meets the previous attempt's request hash.
  `checkout_create_in_progress` keeps the sheet open, so the same submit can
  be sent again.
- **The price picker lists only active `ONE_TIME` prices.** `LinePricePicker`
  takes an optional `priceType`. The invoice line sheet omits it and still
  lists every type.
- **A toast can carry one action.** `@senly/ui`'s toast renders
  `Toast.Action` as an outline `xs` button, and renders nothing when a toast
  has no `actionProps`. The create toast offers "Copy link" only when the
  session has a link, and a toast says whether the copy worked.
- **Copy only while the link works.** On an `OPEN` session the link has a
  Copy button. On any other status the URL is muted, with "No longer
  works". A session without a link reads "No shareable link".
- **Nothing says "Paid".** A `COMPLETE` session gets a positive badge, and
  the Payment intent card shows only the intent's id and its own status
  badge.
- **Line rows keep focus.** Removing a line item moves focus to the remove
  button that took its place, else the one above. When one line is left,
  its remove is disabled and focus moves to "Add line item".
- **Cursors are held to the `cs_` id shape**, and a URL carrying both
  cursors heals to `starting_after`, as on subscriptions.

Tests: `checkout-sessions-search`, `checkout-write-form`,
`checkout-sessions-page` (the client paths, the create body with its key,
and the stale rule), `domain-format`'s `COMPLETE` tone, and the nav block in
`router-phase3`. The browser pass against the fixture covered the list,
detail, Expire, create and the customer link.

Deferred: the sheet's product search still lists products that have no
one-time price, and choosing one shows "has no active one-time price".
