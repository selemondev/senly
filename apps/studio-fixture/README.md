# @senly/studio-fixture

A host app whose only job is to boot a **real** `createSenly` instance so
Senly Studio can be developed and verified against real SQL: real Postgres
enums, real foreign keys, real `information_schema`.

It runs two containers (`postgres:16-alpine`, `redis:7-alpine`) on deliberately
non-default host ports, builds the Senly schema with **`senly migrate`**, and seeds
deterministic fixture rows.

## Run it

From this directory:

```bash
bun run up     # start postgres on 127.0.0.1:55432 and redis on 127.0.0.1:56379
bun run seed   # run senly migrate, then insert fixture rows
bun run demo   # serve /demo/checkout and /api/billing/* on http://127.0.0.1:3000
```

`/demo/checkout` seeds two demo prices — a USD-only price (reaching the `Stablecoins` row) and a KES price with a USD `currency_options` entry (reaching the `Stablecoins (USD)` row).

Each scenario links to "Pay in Checkout", which opens `@senly/react` Checkout from
`apps/checkout-fixture` (**`bun run dev`** there, port 4310) with browser wallets and
WalletConnect. The checkout fixture proxies `/api/billing` to this server
(`SENLY_DEMO_API_ORIGIN`, default `http://127.0.0.1:3000`). WalletConnect shows only
when this server has `SENLY_WALLETCONNECT_PROJECT_ID`. `SENLY_CHECKOUT_FIXTURE_URL`
moves the link to another Checkout host.

`src/wallet-e2e.ts` runs this server for the Checkout wallet e2e: it creates its own
database `senly_wallet_e2e_<pid>` and runs **`senly migrate`** on it, uses Redis database 11,
starts anvil on the local EVM chain with test USDC, and serves the checkout fixture on
port 4311. It drops the database and stops anvil when it exits. Run it with **`bun run up`**
first, then from `apps/checkout-fixture`: **`npx e2e run --config e2e.server.config.ts`**.

Then, from the **repo root**:

```bash
NODE_ENV=development bunx @senly/studio ./apps/studio-fixture/src/senly.ts
```

Studio opens and prints its hosted pairing URL:

```
Senly Studio running at https://studio.senly.dev/#token=…&port=4984
```

Add `--no-open` to skip launching a browser.

## Working on the Studio UI

Run the UI from source (**`bun run dev:ui`** in `packages/studio`, port 4400) and
start the connector with `--dev-ui`. It prints a second line with the run's
token already spliced in, so pairing is one click:

```
Dev UI pairing:         http://localhost:4400/#token=…&port=4983
```

`--dev-ui <port>` targets a dev server on another port.

## Stopping and resetting

```bash
bun run down   # remove both containers; the postgres volume is kept
```

**`up`** after **`down`** still has the seeded rows, because the data lives in the
named volume `senly-studio-fixture-pgdata`. To throw the data away:

```bash
bun run down && docker volume rm senly-studio-fixture-pgdata
```

**`seed`** runs **`senly migrate`** (the CLI from `packages/cli/src`, with
`src/senly.ts` as its config) before it inserts rows, so every **`seed`** brings an
existing volume to the current Senly schema. A volume seeded from
`schema.pg.sql` records only the newest migration step and fails to migrate;
throw its data away as above, then **`up`** and **`seed`** again.

## Seed data

**`bun run seed`** is safe to re-run: it truncates the tables it owns and inserts
the same rows every time (fixed clock, fixed PRNG seed, index-derived UUIDs),
so explorer screenshots and tests stay stable. Every live customer has a
subscription, an external ID, a saved M-Pesa line and at least one completed
payment; every table has rows except `customer_meter_credit_adjustments`
(`src/seed-extra.ts` fills the agent, benefit, credit, receipt and audit tables;
`src/seed-ops.ts` fills the payout, ledger, email, test clock and usage-limit
tables). It prints a per-table summary; the core tables read:

```
seeded rows
  customers                      40
  payment_methods                48
  products                        8
  meters                          8
  prices                         23
  price_tiers                     5
  discounts                       7
  discount_products               2
  subscriptions                  37
  subscription_items             62
  subscription_seats              6
  usage_events                 1995
  payment_intents               109
  checkout_sessions              25
  checkout_session_line_items    30
  invoices                       90
  invoice_line_items             94
  discount_redemptions          131
  transactions                  113
  refunds                         5
  …
```

The benefit tables cover every status Studio filters on:

- 10 benefits: 8 active, 1 inactive (`quarterly-account-review`, still on
  Priority Support) and 1 deleted (`legacy-reports`).
- 158 grants: 121 granted, 28 revoked, 6 pending (six types) and 3 failed
  (credits, licence keys, feature flag), each failed grant with its `error`.
  Each paid checkout grants the benefits of the products it sold, and a fully
  refunded checkout's grants are revoked. Five grants have no subscription or
  payment (`manual`): four granted (three expiring in 7, 30 and 90 days) and
  one revoked after its expiry.
- 58 Discord, GitHub and Slack deliveries, all on granted or revoked grants:
  42 delivered, 3 pending, 11 failed and 2 `REVOCATION_REQUIRED`. Every
  provider has a pending and a failed delivery. Each revoked Discord or GitHub
  grant's delivery failed with `benefit grant is REVOKED`; each revoked Slack
  grant's delivery is `REVOCATION_REQUIRED`.
- 288 events: `benefit.created|updated|deleted`,
  `benefit_grant.granted|revoked|failed|manual_revocation_required` and
  `benefit_fulfillment.delivered|failed`.

The operations tables (`src/seed-ops.ts`) cover the newer screens:

- 12 payouts: 3 succeeded, 2 failed, 2 canceled, 2 pending and 3 processing.
  Five are paid from a customer balance; two processing payouts wait on
  reconciliation (`provider_metadata.reconciliation.pending`). Succeeded payouts
  carry their ledger postings and fees.
- 6 customers hold a positive balance (75,000, 120,000, 380,000, 450,000,
  850,000 and 5,850,000 minor units); 17 balance transactions include
  `PAYOUT`, `PAYOUT_RETURNED` and 2 `ADJUSTMENT` credits from repeated M-PESA
  receipts.
- 7 ledger findings: 6 open (4 critical, 2 high) and 1 resolved.
- 4 test clocks (ready, advancing, failed and a deleted one) with 4 customers
  attached.
- 4 processing payment intents flagged `reconciliation_required_at` after a
  late M-PESA prompt success repeated a paybill receipt: 2 credited to the
  customer balance (`credited_at`, `balance_transaction_id`, a Dr
  `PROVIDER_CLEARING` / Cr `CUSTOMER_BALANCE` posting), 1 flagged without a credit
  because the callback carried the receipt number already recorded, and 1
  flagged without a credit because the customer is deleted.
- 4 usage-limit counters with 9 changes; 3 entitlement overrides.
- 12 revenue recognition slices on 3 invoices, 3 already recognized.
- 12 plugin hook deliveries (pending, claimed and failed).
- 5 discount codes; 3 open checkout sessions and 3 subscriptions carry stacked
  discounts (`additional_discounts`, `additional_discount_ids`).
- 2 webhook endpoints with their own signing secret (one mid-rotation) and 2
  that share the instance secret.
- 2 credit notes (1 issued, 1 void), 3 payment links, 3 usage alerts, 40
  provider callbacks, 1,990 meter usage rollups, 3 customer and 3 benefit
  portal sessions, and the invoice number sequences.

Amounts are integer minor units. Several tables carry populated `jsonb`
columns with nested objects and arrays (`customers.metadata`,
`products.package_dimensions`, `payment_intents.provider_metadata`,
`events.data`, `webhook_deliveries.payload` / `headers`) so the explorer's
cell renderers have real structured values to display. The Senly schema
declares no `bytea` column, so none is seeded.

## Job history

```bash
bun run seed:jobs   # fill the five Senly BullMQ queues; run after `seed`
```

**`seed:jobs`** empties `senly-webhook-delivery`, `senly-payment-process`,
`senly-invoice-process`, `senly-subscription-process` and `senly-email-delivery`,
then writes about 650 jobs over the seeded rows' ids, with Senly's job names,
jobIds, payloads, return values and worker errors:

- completed and failed history over the last 7 days, about half of it in the
  last 24 hours, including jobs that failed and then succeeded on a retry;
- waiting, prioritized and delayed jobs, and webhook deliveries waiting to retry;
- the 12 repeatable schedulers Senly registers, with their ids, intervals and
  job names.

The email queue stays paused. The fixture configures a stand-in email adapter,
because Senly creates `senly-email-delivery` only when an email adapter is set.
The jobs are the same on every run (fixed PRNG seed); their times are relative
to the current minute. Redis keeps no data across **`down`**, so run **`seed:jobs`**
again after every **`up`**.

## Configuration

| Variable               | Default                   | Purpose                               |
| ---------------------- | ------------------------- | ------------------------------------- |
| `DATABASE_URL`         | the **`up`** container    | Point the fixture at another Postgres |
| `REDIS_URL`            | `redis://127.0.0.1:56379` | Point the fixture at another Redis    |
| `SENLY_BASE_URL`       | `http://127.0.0.1:3000`   | `baseURL` passed to `createSenly`     |
| `SENLY_FIXTURE_SECRET` | a dev constant            | Webhook signing secret                |
| `NODE_ENV`             | `development`             | Mode the fixture boots in             |

Redis is required even though Studio never enqueues anything: `createSenly`
builds its BullMQ queues on every boot. Studio mode only skips starting
workers and registering repeatable schedulers.

> **Note for this dev machine:** the shell session here predates the user's
> `docker` group membership, so plain **`docker …`** (and therefore **`bun run up`**)
> fails with "permission denied". Work around it per-command with
> **`newgrp docker < script.sh`**, or just open a fresh login shell. This is a
> local session quirk, not a requirement of the project.
