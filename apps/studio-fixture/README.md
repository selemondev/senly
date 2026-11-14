# @senly/studio-fixture

A host app whose only job is to boot a **real** `createSenly` instance so
Senly Studio can be developed and verified against real SQL: real Postgres
enums, real foreign keys, real `information_schema`.

It runs two containers (`postgres:16-alpine`, `redis:7-alpine`) on deliberately
non-default host ports, applies the generated Senly DDL
(`packages/senly/tests/support/schema.pg.sql`, 50 tables), and seeds
deterministic fixture rows.

## Run it

From this directory:

```bash
bun run up     # start postgres on 127.0.0.1:55432 and redis on 127.0.0.1:56379
bun run seed   # apply the DDL (once) and insert fixture rows
```

Then, from the **repo root**:

```bash
bunx @senly/studio ./apps/studio-fixture/src/senly.ts
```

Studio opens and prints its local pairing URL, then a hosted-UI pairing URL:

```
Senly Studio running at http://127.0.0.1:4984/#token=…&port=4984
Hosted UI pairing: https://studio.senly.app/#token=…&port=4984
```

Add `--no-open` to skip launching a browser.

## Working on the Studio UI

Run the UI from source (`bun run dev:ui` in `packages/studio`, port 4400) and
start the connector with `--dev-ui`. It prints a third line with the run's
token already spliced in, so pairing is one click:

```
Dev UI pairing:    http://localhost:4400/#token=…&port=4983
```

`--dev-ui <port>` targets a dev server on another port.

## Stopping and resetting

```bash
bun run down   # remove both containers; the postgres volume is kept
```

`up` after `down` still has the seeded rows, because the data lives in the
named volume `senly-studio-fixture-pgdata`. To throw the data away:

```bash
bun run down && docker volume rm senly-studio-fixture-pgdata
```

`seed` applies the DDL only to an empty database, so an existing volume keeps
the tables it was created with. After `schema.pg.sql` changes, throw the data
away as above, then `up` and `seed` again to get the new DDL.

## Seed data

`bun run seed` is safe to re-run: it truncates the tables it owns and inserts
the same rows every time (fixed clock, fixed PRNG seed, index-derived UUIDs),
so explorer screenshots and tests stay stable. Every live customer has a
subscription, an external ID, a saved M-Pesa line and at least one completed
payment; every table except `test_clocks` has rows (`src/seed-extra.ts` fills the
agent, benefit, credit, receipt and audit tables). It prints a per-table
summary; the core tables read:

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
- 153 grants: 122 granted, 22 revoked, 6 pending (six types) and 3 failed
  (credits, licence keys, feature flag), each failed grant with its `error`.
  Each paid checkout grants the benefits of the products it sold, and a fully
  refunded checkout's grants are revoked.
- 58 Discord, GitHub and Slack deliveries, all on granted or revoked grants:
  44 delivered, 3 pending and 11 failed. Every provider has a pending and a
  failed delivery, and each revoked grant's delivery failed with
  `benefit grant is REVOKED`.
- 275 events: `benefit.created|updated|deleted`,
  `benefit_grant.granted|revoked|failed` and
  `benefit_fulfillment.delivered|failed`.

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

`seed:jobs` empties `senly-webhook-delivery`, `senly-payment-process`,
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
to the current minute. Redis keeps no data across `down`, so run `seed:jobs`
again after every `up`.

## Configuration

| Variable               | Default                   | Purpose                               |
| ---------------------- | ------------------------- | ------------------------------------- |
| `DATABASE_URL`         | the `up` container        | Point the fixture at another Postgres |
| `REDIS_URL`            | `redis://127.0.0.1:56379` | Point the fixture at another Redis    |
| `SENLY_BASE_URL`       | `http://127.0.0.1:3000`   | `baseURL` passed to `createSenly`     |
| `SENLY_FIXTURE_SECRET` | a dev constant            | Webhook signing secret                |
| `NODE_ENV`             | `development`             | Mode the fixture boots in             |

Redis is required even though Studio never enqueues anything: `createSenly`
builds its BullMQ queues on every boot. Studio mode only skips starting
workers and registering repeatable schedulers.

> **Note for this dev machine:** the shell session here predates the user's
> `docker` group membership, so plain `docker …` (and therefore `bun run up`)
> fails with "permission denied". Work around it per-command with
> `newgrp docker < script.sh`, or just open a fresh login shell. This is a
> local session quirk, not a requirement of the project.
