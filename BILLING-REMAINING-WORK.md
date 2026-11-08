# Billing work remaining

`dev` includes every code change through PR #720. The billing defect series is merged as PRs #190–#324. On 2026-11-08 the R000001 refund fix (#325–#331), the metering feature (#332–#343), the paybill conflict fixes (#344–#351), the time zones feature (#354–#370), the Studio demo boot fix (#372), the webhook endpoint health feature (#373–#391), the meter-usage-once fix (#394–#411), the dunning cadence and M-PESA callback log feature (#413–#443), the section 2 review fixes (#445–#461), the global row lock order (#463–#473), the trial-end and usage window fixes (#475–#486), the security audit fixes (through #508), the invoice and subscription guards (through #529), the collection and job recovery fixes (through #553), the refund and test clock guards (through #576), the usage grace and meter event cancel rules (through #586), the invoicing rules (through #596), the API conformance fixes (#600–#697), the customer balance feature (#699, built from design A.balance) and the ported industry-gaps features (#702–#720, section 6) were reviewed and merged. This file lists every open item, in the order to take them.

## Status (2026-11-08)

Every fix and feature in this file is built, reviewed and merged into `dev`, and every branch is pushed. None of it has been run yet.

**Not done yet:**

1. **Test pass:** no tests were written or run, per the owner ruling. Section 3 names the existing tests these changes made wrong. This is the biggest open item, because no feature has been run against a database yet.
2. **MySQL:** none of the new tables or columns have been run on MySQL.
3. **Live checks:** no Studio page was opened in a browser and no route was called against a running app.
4. **Upgrade steps for existing databases:**
   - Meters: existing meters need a rollup rebuild.
   - Schedules: existing schedules need the backfill SQL in `cli.mdx`.

**Left out by owner decision:**

- Tax: no tax plugin is built. Only the hook exists.
- Decimal usage values: not built.

**Small known issues, recorded but not fixed (none moves money):**

- Checkout: if a promo code is applied at the exact moment of payment, the session can show a different code than the one the subscription carries. The charge is still correct.
- Metering: meters created in Studio bill from raw events until someone runs a rollup rebuild.
- Owner notes: section 2 keeps items for the owner to decide on, such as the rare case where a late M-PESA payment can't be told apart from a paybill payment already credited to the balance, and webhook error-text retention.

## 1. Branches not merged yet

No billing branch is waiting to merge. The old industry-gaps branches (section 6) are ported feature by feature, never merged.

## 2. Open items from the 2026-11-08 reviews

Items 1–7 of the earlier list are fixed and merged: meter credit held window, metering docs and expiry sweep cursor (#448–#452), refund cancel and reversal rechecks (#453–#461), paybill conflict evidence (#445–#447). Owner rule from 2026-11-08: any finding that can change an amount, lose or duplicate a payment, event or usage unit, or leave ledger, invoice or balance state inconsistent is at least Important and is fixed before merge.

1. **Paybill forgery residual (accepted):** without C2B validation, a forged confirmation that arrives first still chooses the invoice when the genuine one never comes. Merchants with validation are covered by the TransID binding.
2. **Standards audits (done 2026-11-08):** API and data, security and M-PESA, and billing features against established billing practice found 2 Critical (trial-end invoices bill usage twice, fixed in #475–#486) and about 45 Important findings. Every fix branch is merged. A refund whose reversal reached M-PESA can be canceled or retried only after Transaction Status confirms the failure; whether M-PESA ever reports such a failure is unverified (owner note).
3. **Owner rulings from the audits (2026-11-08), merged:** subscriptions keep renewing while PAST_DUE or UNPAID, and subscriptions already behind bill every missed period on upgrade; the first invoice and ALWAYS_INVOICE proration invoices finalize at once; invoices get sequential per-prefix numbers (`INV-000001`) at finalize, and drafts from before the upgrade keep their old number until then; UNPAID subscriptions get no automatic charge and their invoice email carries the payment link (#588–#596); usage finalization grace (default 1 h, max 72 h), meter event cancel within 24 h before invoicing, the first-tier flat fee at zero usage, an immediate cancel inside the grace ending at the period end while billing usage up to the cancel, and a cancel at period end billing its final usage invoice after the grace (#577–#586); Idempotency-Key reuse with a different body returns 422, database or Redis outages return 503 `DATABASE_UNAVAILABLE` with `Retry-After`, and price tiers list in ascending `up_to` order (#600–#697). `provider_metadata` keeps an allowlist only. From #697 on, a branch may merge as one PR when the owner asks for speed; its commits stay in history through the merge commit.
4. **Time zones, column default (owner note):** `subscriptions.billing_time_zone` keeps `default 'UTC'` on the column, because the generator refuses a NOT NULL column without one and the default is what fills existing rows. An insert that leaves out the zone bills on UTC instead of failing. The design said no runtime default applies.
5. **Time zones, test clock shortcuts:** Studio "+1 month" (`test-clocks/advance.ts` `plusMonthUtc`) and the CLI `clock advance --to 1m` still add months in UTC. From 31 Jan 00:30 EAT they land on 1 Mar 00:30 EAT, not 28 Feb. They still pass the renewal, so billing is unaffected.
6. **Webhooks, receiver text in `error` (owner question):** `webhook_deliveries.error` keeps up to 512 characters of the receiver's response body until the row is deleted at 90 days. The design redacts only `payload` and `response_body`, at 30 days.
7. **Owner ruling, duplicate prices:** a subscription may not hold two live items on one price (409 `SUBSCRIPTION_ITEM_DUPLICATE_PRICE`). Subscriptions that already hold two live items on one price keep billing the latest reading across both; this matters only for a database created before #409.
8. **Existing databases after meter-usage-once:** `migrate` stops until the `usage_records.price_id` SQL in `cli.mdx` "Usage record prices" runs. Usage lines written before `invoice_line_items.meter_id` existed are marked by the SQL in "Usage line meters"; until then their events can bill a second time on another subscription.
9. **Paybill conflict, evidence and log text:** if the second confirmation's route fails after writing the Redis conflict key but before its database write, and Safaricom never resends, the stored marker keeps `confirmations: []`. Separately, the route picks its log message from the receipt it read before locking, so after a racing settlement it logs "unmatched receipt" for a receipt that paid an invoice. The row data is correct in both cases.
10. **MySQL:** the webhook, dunning, callback log, meter-usage and customer balance schema changes are built from the registry and not run against MySQL.
11. **Customer balance, status-query STK success (owner note):** an STK success reported by a status query carries no M-PESA receipt number. When the same customer also paid by paybill with the same reference, and the merchant canceled the payment intent and credited that receipt to the balance, the late success is matched to the credited receipt and is not captured; it is logged as `stk_receipt_already_recorded`. With Pull the STK payment's own receipt can still be credited; in Transaction Status mode without Pull, that second payment needs manual reconciliation.
12. **Customer balance, late claim event:** a paybill receipt claimed for an STK payment after its `payment_receipt.unmatched` event went out keeps that event; no withdrawal event is sent.

## 3. Test pass (after every fix and feature is built)

The owner ruled on 2026-11-07 that no tests are written or run until every fix, update and feature is built. Then:

1. Rebuild every package before running tests: `bunx turbo build --filter='./packages/*'`. A stale `packages/machines/dist` made `invoice-lifecycle-random` fail at wave 43. The source was correct; only the old build still refused FAILED → SUCCEEDED refunds.
2. Run the full gate on `dev`: install, build, lint, `format:check`, `typecheck`, `typecheck:test` (757 errors already on `dev` before this work; add none), turbo `check-types`, `bunx vitest run --project root --maxWorkers=2`. Known baselines: MySQL suites (no MySQL image locally), `tunnel.test.ts` "two inits race", Studio `database-routes` EPIPE, docs cli-capture 60 s timeout under load.
3. Apply the held test patches (appendix B), then write the tests listed in appendix C.
4. Rework `tests/queue/auto-charge-limit.integration.test.ts`: it uses a SEND_INVOICE subscription, so it never reaches the PAST_DUE → UNPAID path.
5. MySQL behaviour of every schema change in the series is unverified.
6. Tests the audit fixes made wrong (not edited yet): `invoice-actions.test.ts` and `domain-writes-invoices.test.ts:663-690` (UNCOLLECTIBLE can be voided); `subscription-actions…:436-470`, `subscription-proration-lifecycle…:419-443`, `subscription-pricing…:557-582, 603-625`, `subscription-cancel-effects…:609-623` (prorated cancel credit); tests using instance secrets shorter than 24 bytes; `provider_metadata` shape tests; tests that read `phone_number` or `raw_callback` from job data.
7. Tests the section 6 ports made wrong (not edited yet): `tests/schemas/product-schema.integration.test.ts` (table count); `subscription-lifecycle-simulation.integration.test.ts:732` (`keep_unplaced_credit`); tests expecting 400 where API conformance now answers 409 or 422; Studio domain fixtures that compare whole customer or invoice objects (new `external_references`, `limits`, `usage_limits` fields); tests that advance a test clock just past a period end (60-minute finalization grace); `send-invoice-dates.integration.test.ts:210` (first SEND_INVOICE invoice finalizes at create).

## 4. Issue #250 features (owner chose to build all of them)

Ratiba (standing orders) is removed from the list and is never built. Five designs are written (appendix A). Each lists its approaches, a recommendation, schema, API, jobs, Studio and docs changes, the owner questions with proposed defaults, sizes, and lanes.

On 2026-11-08 the owner accepted every proposed default in all five designs, with one change to A.webhooks W-A. An endpoint signs with the instance secret (`SENLY_WEBHOOK_SECRET`) by default, as today. A per-endpoint `whsec_` secret is opt-in: generated or imported on create, or through `rotate_secret`, with an overlap window. `rotate_secret` with `{ shared: true }` returns an endpoint to the instance secret. `GET …/secret` on a shared endpoint returns 409 `WEBHOOK_ENDPOINT_SECRET_SHARED`. A shared endpoint is the normal state, not a legacy one, so `doctor` does not warn about it.

| Design             | Features                                                                                                                                             | Size (agent-hours) | State              |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------ |
| Balance            | Customer credit balance for unplaced proration credit; unmatched paybill money as balance with an API; ledger entries for credit grants and disputes | about 39           | Merged (#699)      |
| Time               | Billing periods in the customer's time zone; billing anchors in East Africa Time (also fixes renewals computed on the UTC calendar)                  | about 11           | Merged (#354–#370) |
| Metering           | Stored per-credit remainder; credit expiry; `UNIQUE_COUNT`, `MIN` and `AVG` aggregations                                                             | about 22           | Merged             |
| Webhooks           | Per-endpoint secrets and rotation; auto-disable; `410` and `Retry-After`; PII retention                                                              | about 34.5         | Merged (#373–#391) |
| Dunning and M-PESA | Dunning cadence and smart retry timing; inbound callback log                                                                                         | about 31           | Merged (#413–#443) |

## 5. Merging and housekeeping

- **Merge rule:** a separate reviewer passes each branch, and its findings are fixed, before merge. Type check (`bun run typecheck`, then `bun run check-types` in `packages/senly` and `packages/studio`) on the rebased branch.
- **Merge helper:** one PR per commit into `dev`, merged with a merge commit. For each commit from `git merge-base origin/dev <branch>` to the tip: push the commit to a branch named from its subject (`fix/`, `feat/` or `docs/` plus the subject in kebab case, 64 characters at most), `gh pr create --base dev --title <subject> --body <commit body>`, then `gh pr merge --merge`. The script lives at `~/.cache/senly-merge/merge.py` on each machine that ran merges; `~/.cache/senly-merge/regen-lock.sh` next to it rebuilds the schema lock.
- **Schema lock conflicts:** run `bunx turbo build --filter='./packages/*'`, then in `packages/senly` write `computeSchemaVersionLock()` from `src/schemas/version-lock.ts` to `src/schemas/schema-version-lock.json` as 2-space JSON with a trailing newline.
- **Local worktrees on the first machine** under `.worktrees/`: the merged ones (`end-replaced-metered`, `fix-dunning-zero-due`, `fix-proration-in-flight`, `refuse-metered-records`, `meter-swap-shadow`, `line-item-amounts`, `subscription-claim-order`, `refund-r000001`, `metering`, `paybill-forgery`, `paybill-forgery-findings`), `metering-agg` (scratch copy of work merged with metering) and `capture-source-id` (no changes) can be removed.
- **Old-run worktrees** under `.worktrees/` on the first machine (`credit-notes`, `fix-cli-tracing`, `fix-invoice-docs`, `fix-plugin-hooks`, `fix-progressive`, `fix-reports`, `fix-schedules`, `fix-usage-limits`, `integration`, `metering-scale`, `tax-model`): their commits and edits are pushed (section 6), so the worktrees can be removed.
- **Stash** `portal compare-plans matrix restyle (wrong target)` is pushed as branch `wip/portal-compare-plans-restyle`; apply it with `git stash apply origin/wip/portal-compare-plans-restyle`.

## 6. Old industry-gaps run (ported, not merged)

An earlier run built a second set of features and fixes on `338f7465` (#187). Those branches were never merged or rebased; every wanted feature was rebuilt on current `dev`, reviewed and merged as #702–#720 (table below). The old branches stay on `origin` for reference only.

**Layout:**

- `integration/industry-gaps` merges these lanes: `feat/cli-tracing`, `feat/customer-portal`, `feat/dunning-reporting`, `feat/instalments`, `feat/intervals-cancel`, `feat/invoice-documents`, `feat/numeric-entitlements`, `feat/plugin-invoice-hooks`, `feat/progressive-billing`, `feat/subscription-schedules`, `feat/usage-limits`, `feat/webhook-secrets` and `feat/trials-reminders`. Its tip `002f5ed8` is the `feat/trials-reminders` merge, which was in progress with its conflicts resolved when the run stopped.
- The `fix/*` branches below branch from `7ac94729` (integration before that merge) and hold review fixes for one lane each.
- Four lanes branch from `338f7465` and are not in integration.

| Branch                       | Holds                                                                                                              | Overlap with later work                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `fix/cli-tracing`            | `listen --forward-to` ordering, reconnect and secret checks; `trigger --allow-remote`; Daraja result code on spans |                                                                         |
| `fix/entitlements`           | Override event keys; enforced limits and the 0–2,147,483,647 range in Studio                                       |                                                                         |
| `fix/instalments`            | Instalment amount checks, overpayment refunds and instalment VAT under the row lock                                |                                                                         |
| `fix/intervals`              | Cancel refunds, `cancel_at` moves and proration netting                                                            |                                                                         |
| `fix/invoice-docs`           | Receipt and PDF refusals, invoice number sequence on Studio boot, till mode docs                                   |                                                                         |
| `fix/plugin-hooks`           | Lifecycle hook order, stored IDs, `onFailed` after retries, `invoice.finalized` on subscription changes            |                                                                         |
| `fix/portal`                 | Customer portal token, race and audit fixes                                                                        |                                                                         |
| `fix/progressive`            | Threshold invoice coverage by meter, discount cap, `billing_thresholds` refusals                                   |                                                                         |
| `fix/reports`                | MRR exclusions, report range checks, pause intervals from status events                                            |                                                                         |
| `fix/schedules`              | Schedule cancel, seat checks and `subscription.updated` on phase change                                            |                                                                         |
| `fix/usage-limits`           | Hard caps on late usage, one measurement per event, 201 when alert firing fails                                    |                                                                         |
| `fix/webhook-secrets`        | `roll_secret` fixes and signature candidate parsing                                                                | `feat/webhook-endpoint-health` redesigns endpoint secrets               |
| `feat/credit-notes`          | Credit notes, a KES customer balance, refund and VAT rules, Studio pages                                           | `feat/customer-balance` builds the balance again from design A.balance  |
| `feat/metering-scale`        | Decimal usage, hourly rollups, batch/cancel/rebuild routes, MIN and UNIQUE_COUNT meters                            | Merged metering (#332–#343) added MIN, UNIQUE_COUNT and AVG another way |
| `feat/subscription-checkout` | Subscription checkout sessions, guest checkout, promotion codes, payment links                                     |                                                                         |
| `feat/tax-model`             | VAT-inclusive prices, product tax classes, KRA PINs, zero-rated and exempt revenue accounts                        |                                                                         |
| `feat/docs-gaps`             | Benefits, Customer portal and Subscriptions docs pages (branches from `e32b5e30` inside integration)               |                                                                         |

**Owner decision (2026-11-08):** every feature is wanted; nothing is deferred or dropped unless `dev` already has a better version. Nothing from these branches is merged or rebased: each feature is rebuilt on current `dev`, reviewed and merged with the section 5 rule.

| Feature                                                                               | State                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Subscription checkout, guest checkout, promotion codes, payment links                 | Merged (#718); a payment-link visitor with an existing email gets a new invoice-billed subscription without that customer's balance or payment methods                                   |
| Tax model: VAT-inclusive prices, tax classes, KRA PINs, zero-rated and exempt revenue | Not built (owner). Products keep a `tax` rate (0–100, set at create); one plugin may supply `calculateLineTax` for inclusive prices, exemptions and rates (#714); no tax plugin is built |
| Invoice PDFs and receipts                                                             | Merged (#707), with the `invoice.paid` email and till payments                                                                                                                           |
| Plugin invoice hooks                                                                  | Merged (#706), with invoice external references                                                                                                                                          |
| CLI tracing: `listen --forward-to`, `trigger --allow-remote`, Daraja codes on spans   | Merged (#702)                                                                                                                                                                            |
| Interval switching and cancel refunds                                                 | Merged (#715)                                                                                                                                                                            |
| Subscription schedule phases                                                          | Merged (#713); existing schedule rows need the backfill SQL in `cli.mdx`                                                                                                                 |
| MRR and reports                                                                       | Merged (#705)                                                                                                                                                                            |
| Credit notes                                                                          | Merged (#720): reduce amount due, credit to balance or refund, numbered `CN-000001` on the invoice counter                                                                               |
| Metering scale                                                                        | Rollups, batch events and rebuild jobs merged (#711); existing meters bill from raw events until a rebuild. Decimal usage values not built (owner)                                       |
| Instalments (part payments)                                                           | Merged (#708); fixed instalment schedules did not exist in the old branch                                                                                                                |
| Progressive billing thresholds                                                        | Merged (#719)                                                                                                                                                                            |
| Usage limits and alerts                                                               | Merged (#716)                                                                                                                                                                            |
| Numeric entitlements (LIMIT benefits, overrides)                                      | Merged (#704)                                                                                                                                                                            |
| Customer portal                                                                       | Merged (#712)                                                                                                                                                                            |
| Trial reminders, renewal reminders, `trial_end` changes                               | Merged (#709)                                                                                                                                                                            |
| Benefits, Customer portal and Subscriptions docs pages                                | Merged (#703)                                                                                                                                                                            |
| Webhook secret rolling                                                                | Not ported: `dev`'s webhook endpoint health gives each endpoint its own secret with rotation                                                                                             |

---

## Appendix A. Feature designs

### A.balance

#### Design: customer balance and ledger (issue #250)

Group: customer balance and ledger. Read from origin/dev `2666568` (worktree `/tmp/design-balance`). Paths are relative to `packages/senly/src` unless they start with `packages/` or `apps/`. `IA` = `db/adapters/internal-adapter.ts`.

Features:

1. A customer credit balance that holds unplaced proration credit.
2. Unmatched paybill money kept as customer balance, with an API.
3. Ledger entries for credit grants and disputes.

Features 1 and 2 share one customer-balance model, described first. Feature 3 is mostly the ledger side of that model, plus external reversals (M-PESA's form of a dispute).

---

##### 0. Shared model: the customer balance

###### Facts from the code today

- No balance exists anywhere. `customers` has no money column (`schema-registry/versions/2026-08-27/tables/customers.ts`).
- Ledger accounts (`packages/shared/src/constants.ts:341`, enum `ledger_account` in `tables/ledger-entries.ts`): `MPESA_CLEARING`, `CUSTOMER_RECEIVABLE` (unused), `REVENUE`, `REFUNDS_PAYABLE` (unused), `CREDITS_LIABILITY`, `VAT_PAYABLE`. `ledger_entries.amount` is int32 and `immutable()`.
- `CREDITS_LIABILITY` already holds the shilling-rounding excess of each capture (`payments/capture.ts:99`, `quantizeToShillingMinorUnits(amount) - amount`). It is released again by refunds (`worker.ts:2860`).
- The only callers of `postLedgerGroup` are `payments/capture.ts:94` (capture) and `worker.ts:2864` (refund settled). `creditsGrantedPosting` (`ledger/postings.ts:150`, DEBIT `REVENUE` / CREDIT `CREDITS_LIABILITY`) has no caller.
- VAT basis is cash only (`init/base.ts:323` refuses `accrual`). The VAT in each capture comes from `captureTaxPortion` (`ledger/tax-allocation.ts:39`).
- Reconciliation (`ledger/ledger-reconciliation.ts`, run by the `checkLedgerConservation` job in `queue/workers/worker.config.ts:760`) checks I1 conservation, I8 clearing ≥ 0, I9 refunds posted, I10 tax liability, I11 captures posted and I12 refunds within capture. I10 (`invariants/invariants.ts:315`) lets only a refund or a tax remittance debit `VAT_PAYABLE`.
- Invoice money columns are bigint (`tables/invoices.ts:30-35`). `finalizeInvoice` (`IA:8227`) is the one DRAFT→OPEN path. The API route `/invoices/:id/finalize` and the worker's `finalizeDraftInvoice` (`worker.ts:3031`) both call it. It marks a zero-due invoice PAID at once (`IA:8279-8295`).
- `payInvoiceIfCurrent` (`IA:8325`) already supports partial payment: `amount_paid` adds up, and the surplus comes back as `unapplied`.

###### Approaches

|                 | Model                                                                                                                             | Cost                                                                                                  | Main trade-off                                                                                                  |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| A (recommended) | Running `customers.balance` (bigint) plus an append-only `customer_balance_transactions` table. Each row stores `ending_balance`. | Write O(1) under one customer row lock. Read O(1). History O(page).                                   | Per-customer write serialization, which is fine at billing rates. No per-credit expiry or source tracking.      |
| B               | Append-only rows only; the balance is `SUM(amount)` at read time.                                                                 | Every finalization reads O(n) rows. A safe read needs a lock anyway (`docs/standards/data.md:45,49`). | No denormalized column to drift, but slower, and the lock is still needed.                                      |
| C               | Lots: each credit is a lot with a `remaining`, consumed FIFO.                                                                     | O(lots) per application.                                                                              | Supports expiry and VAT-by-source. It repeats the meter-credit replay cost that #250 already lists as a defect. |

**Recommend A.** It is the common customer-balance model, the smallest change that never loses money, and the only one with O(1) application. Approach C is worth its cost only if the owner wants balance expiry (Q0.2).

###### Recommended design

**Schema** (migration `2026-08-27` registry plus generated Drizzle/Kysely, Postgres and MySQL):

- `customers.balance bigint not null default 0`, with check `balance >= 0`. A balance is credit owed to the customer. A debt is never stored here; debts stay on invoices.
- New immutable table `customer_balance_transactions`, prefix `cbt`:
  - `id`, `customer_id` (FK restrict), `amount` (int32, signed: + credit, − use), `ending_balance` (bigint), `type` (enum below), `currency`, `description`, `metadata` (json), `created_at`. The clock is the customer's `test_clock_id`, through `runOnRowClock`.
  - Nullable references: `invoice_id`, `subscription_id`, `payment_receipt_id`, `payment_intent_id`, `refund_id`.
  - Types: `PRORATION_CREDIT`, `PAYMENT_RECEIPT`, `INVOICE_APPLIED`, `INVOICE_VOID_RETURNED`, `REFUND`, `ADJUSTMENT`.
  - Partial uniques make job replays harmless:
    - `(subscription_id) WHERE type='PRORATION_CREDIT'`
    - `(payment_receipt_id) WHERE type='PAYMENT_RECEIPT'`
    - `(invoice_id) WHERE type='INVOICE_APPLIED'`
    - `(invoice_id) WHERE type='INVOICE_VOID_RETURNED'`
    - `(refund_id) WHERE type='REFUND'`
    - `(customer_id, idempotency_key)` for `ADJUSTMENT`.
  - An entry is capped at int32. Each one comes from a single payment, refund or invoice application, and invoice applications are capped at the int32 ledger leg. An application above that cap is split across invoices, never inside one leg.
- `invoices.balance_applied bigint not null default 0`. Applied balance also counts in `amount_paid`, so the existing `amount_paid ≤ total` check and the PAID logic do not change.
- Ledger: add account `CUSTOMER_BALANCE` to `LedgerAccount` and the `ledger_account` enum. This is an additive enum value (`ALTER TYPE … ADD VALUE`; on MySQL, modify the enum). `CREDITS_LIABILITY` keeps the rounding excess, so the balance stays reconcilable on its own.
- Core module `src/customer-balance/` (new), with:
  - `creditBalance`
  - `debitBalance`
  - `applyBalanceToInvoice`
  - `applyBalanceToOpenInvoices`
  - `returnAppliedBalance`

  Each function locks the customer row (a touch UPDATE, the `lockSubscription` pattern, `docs/standards/data.md:145`), inserts the row with `ending_balance`, writes `balance = balance + $1` as a relative UPDATE (`data.md:46`), posts the ledger group and emits the event, all in one `runWithTransaction(..., { requireTransaction: true })`.

**Ledger postings** (new builders in `ledger/postings.ts`):

| Movement                            | Debit                                             | Credit                                          |
| ----------------------------------- | ------------------------------------------------- | ----------------------------------------------- |
| Paybill money credited (receipt)    | `MPESA_CLEARING`                                  | `CUSTOMER_BALANCE`                              |
| Proration credit to balance         | `REVENUE` net, `VAT_PAYABLE` tax                  | `CUSTOMER_BALANCE`                              |
| Merchant grant (`ADJUSTMENT` +)     | `REVENUE`                                         | `CUSTOMER_BALANCE`                              |
| Merchant debit (`ADJUSTMENT` −)     | `CUSTOMER_BALANCE`                                | `REVENUE`                                       |
| Applied to an invoice               | `CUSTOMER_BALANCE`                                | `REVENUE` + `VAT_PAYABLE` (`captureTaxPortion`) |
| Returned when the invoice is voided | `REVENUE` + `VAT_PAYABLE` (as posted)             | `CUSTOMER_BALANCE`                              |
| Refund paid out of balance money    | `CUSTOMER_BALANCE` (+ `CREDITS_LIABILITY` excess) | `MPESA_CLEARING`                                |

Reconciliation changes:

- I10: allow source type `customer_balance_transaction` to debit VAT.
- New I13: `SUM(customers.balance)` equals the net of `CUSTOMER_BALANCE` credits minus debits. Both sums run in one statement (`data.md:49`).
- I9: count refunds whose debit leg is `CUSTOMER_BALANCE`.

**Where the balance is applied:**

- Inside `finalizeInvoice` (`IA:8227`), after the invoice becomes OPEN and before the zero-due check. An invoice that the balance covers in full therefore becomes PAID through the existing path.
- Also on two explicit triggers in features 1 and 2.
- It never applies to an invoice that has a PROCESSING payment intent. Lowering `amount_due` under an in-flight STK prompt is exactly the overpayment that PAY-15 describes.

**API:**

- `customer` responses gain `balance` (minor units). This is additive inside `2026-08-27`.
- `GET /customers/:id/balance_transactions` (list, standard pagination).
- `GET /customer_balance_transactions/:id`.
- `POST /customers/:id/balance_transactions` (feature 3 grant or debit).
- `POST /invoices/:id/apply_balance`: applies the balance to one OPEN invoice. Idempotent through the partial unique.

**Events:**

- `customer_balance_transaction.created`, one per row, written by `createEvent` in the same transaction.
- `invoice.updated` for a partial application. `invoice.paid` when the application settles the invoice.

**Errors** (new, in `packages/errors/src/base-error-codes.ts`, each with action and agent guidance):

| Code                                     | Status | Action and agent guidance                                                                                                  |
| ---------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------- |
| `CUSTOMER_BALANCE_INSUFFICIENT`          | 409    | Action: "Debit at most `error.context.balance`." Agent: `retry: none`.                                                     |
| `INVOICE_PAYMENT_IN_PROGRESS`            | 409    | Action: "Apply the balance after the payment in `error.context.payment_intent_id` ends." Agent: `retry: after_wait`, 60 s. |
| `CUSTOMER_BALANCE_TRANSACTION_NOT_FOUND` | 404    | —                                                                                                                          |

**Studio** (its own design system, `@senly/ui`; Web app checklists Customer detail, Table, Form, Modal):

- Customer detail (`packages/studio/ui/src/routes/customers/detail.tsx`) adds:
  - a Balance field;
  - a "Balance history" table (type, amount, ending balance, linked invoice, receipt or subscription);
  - a "Grant or debit" form (amount, description).
- Invoice detail shows "Paid from balance".
- The domain lane is `packages/studio/src/lanes/domain/{contract,read}.ts`.

**Docs:**

- New page `apps/docs/content/docs/customer-balance.mdx`: what credits and spends the balance, the API and the events. Third person throughout.
- Error reference entries for the new codes.

###### Owner questions (model)

- **Q0.1** Should the balance pay invoices automatically at finalization, or only when the merchant applies it?
  - Default: automatically at finalization. The merchant can still call `apply_balance` for OPEN invoices.
- **Q0.2** Does a balance ever expire?
  - Default: no. Saying yes switches to approach C, about 6 more agent-hours.
- **Q0.3** Should a merchant grant (feature 3) pay invoice VAT like money, or reduce taxable value like a credit note?
  - Default: like money. The ledger rule is then the same for every balance source, and invoice VAT never changes after finalization.
- **Q0.4** What happens when a customer with a balance above 0 is deleted?
  - Default: refuse with 409 `CUSTOMER_HAS_BALANCE` until the balance is refunded or debited.

###### Size (model lane B1)

About 10 agent-hours.

Files:

- the new `src/customer-balance/*`
- `schema-registry/versions/2026-08-27/tables/{customer-balance-transactions (new),customers,invoices,ledger-entries,refunds}.ts` and the manifest
- regenerated `generated/**`
- `packages/shared/src/constants.ts` (`LedgerAccount`, `EventsEnum`, `RefundReason`)
- `ledger/postings.ts`, `ledger/ledger-reconciliation.ts`, `invariants/invariants.ts`
- `db/utils/index.ts` (`PREFIXES`: `cbt`, `rcpt`)
- the `finalizeInvoice` hunk of `IA`
- `invoices/void-invoice.ts` (return applied balance)
- `packages/errors/src/base-error-codes.ts`, `api-error-agent.ts`

Every other lane in this group depends on B1.

---

##### 1. Customer credit balance that holds unplaced proration credit

**What and who.** When a subscription ends with downgrade credit that no invoice absorbed, that credit goes into the customer's balance instead of being reported and dropped. Merchant apps read it through the API and events. Studio shows it. The end customer's next invoice spends it.

**Today.**

- A `CREATE_PRORATIONS` downgrade adds to `subscriptions.pending_proration_adjustment` and `pending_proration_tax` (int32, `adjustPendingProration`, `IA:2105-2128`). It can also land on the newest DRAFT invoice (`creditPendingInvoice`).
- A renewal spends as much as the invoice's `chargeTotal` allows, as a "Proration credit" line with `fixedTax` (`IA:3845-3887`). The rest carries to the next renewal.
- At the end of a subscription the remainder strands:
  - A period-end cancel (`worker.ts` `endScheduledCancellation` and the cancel job, `keep_unplaced_credit: true`) writes no invoice and reports the amount as `unapplied_credit` on the subscription and its `subscription.canceled` event (S2 commit `050c1d81`; `IA:964-966`, `IA:3694-3701`).
  - An immediate cancel with credit that no DRAFT can absorb is refused with `PRORATION_CREDIT_NOT_SUPPORTED` (`IA:6668-6685`, `IA:3860-3868`; message in `subscriptions/proration.ts:7`).
- Tests that pin today's behaviour:
  - `tests/api/routes/subscriptions/subscription-proration-lifecycle.integration.test.ts` ("writes no KES 0 final invoice and keeps the unplaced credit…")
  - `tests/queue/subscription-cancel-final-invoice.integration.test.ts:466-499` (the refusal)
  - `tests/queue/subscription-lifecycle-simulation.integration.test.ts:643-649` (the stranded credit)

**Approaches.**

|                 | What                                                                                                                                                                                                                         | Cost                                                                                                       | Trade-off                                                                                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A (recommended) | Keep the per-subscription accumulator and the approved proration lines. At subscription end, move only what is left into the balance (`PRORATION_CREDIT`), then apply it to that subscription's OPEN invoices, oldest first. | O(1) extra rows per cancel. About 4 changed call sites.                                                    | Two homes for credit (accumulator while the subscription lives, balance after it ends). The approved renewal behaviour and its VAT lines stay exactly as they are. |
| B               | Every downgrade credit goes into the balance at once, and the accumulator is removed.                                                                                                                                        | Rewrites proration, renewals and VAT lines, plus a data migration of live accumulators and about 30 tests. | One home for credit. It changes approved behaviour wholesale and moves VAT from line-level to post-tax.                                                            |
| C               | Turn leftover credit into an automatic M-PESA refund at cancel (Lago `:refund`).                                                                                                                                             | Needs a source payment; a reversal per cancel.                                                             | The customer gets cash back. It fails when the period was never paid (SUB-16) or when the credit exceeds one payment.                                              |

**Recommend A.** It is the smallest change that ends both the stranding and the refusal, and it keeps approved work. Applying the credit first to the same subscription's OPEN invoices also settles SUB-16's open case: credit granted for a period that was never paid now pays down the period's own invoice instead of becoming cash-like credit.

**Design.**

- In the closing path (`IA:3669-3701`), when `closing` is set and `pendingNet + pendingTax < 0` after `creditPendingInvoice`:
  1. Call `creditBalance({ type: PRORATION_CREDIT, subscription_id, amount: -(pendingNet+pendingTax), tax: -pendingTax })`.
  2. Zero the accumulator with `adjustPendingProration`.
  3. Call `applyBalanceToOpenInvoices({ subscription_id })`.

  This runs in the same transaction as the cancel. The partial unique on `subscription_id` makes the double `renewAt` replay a no-op.

- Delete `keepUnplacedCredit` and `keep_unplaced_credit`; every closing path behaves the same way.
- Immediate cancel (`IA:6668-6685`, `IA:6770-6775`) no longer throws. Credit beyond the DRAFT sink goes to the balance.
- Delete `PRORATION_CREDIT_NOT_SUPPORTED` with its message, the route mapping (`api/routes/subscriptions/index.ts:147,1749`) and its OpenAPI listing.
- Delete `unapplied_credit` from `subscriptionResponseSchema` (`schemas/versions/2026-08-27/api/subscription.schema.ts`), from `subscriptionResponse` (`IA:964`) and from the route example. The package is still `0.0.0`, so nothing published reads it (Q1.1).
- Ledger: the "proration credit to balance" posting (§0). VAT debit is allowed through the I10 change.
- Events: `customer_balance_transaction.created`. `subscription.canceled` drops `unapplied_credit`.
- Studio: subscription detail links to the balance transaction ("Credit moved to balance").
- Docs: replace the `test-clocks.mdx` paragraph added in `050c1d81`. The new text: "When the subscription ends before an invoice absorbs that credit, the customer's balance receives the amount, and the next invoice spends it."
- Tests: rewrite the three pinned tests to assert the balance row, the ledger group, the replay no-op, and immediate cancel succeeding.

**Owner questions.**

- **Q1.1** Remove `unapplied_credit` from subscriptions and `subscription.canceled` now that the balance holds the credit?
  - Default: remove (clean cutover, unpublished).
- **Q1.2** Should a positive pending amount (an upgrade charge still in the accumulator at cancel) also be settled at cancel?
  - Default: unchanged from today. It stays out of scope here.

**Size.** About 5 agent-hours, lane B2.

- Files: `IA` (closing path, `cancelSubscription`, `subscriptionResponse`), `queue/workers/worker.ts` (two `keep_unplaced_credit` call sites), `subscriptions/proration.ts`, `api/routes/subscriptions/index.ts`, `schemas/versions/2026-08-27/api/subscription.schema.ts`, the three tests above, `apps/docs/content/docs/test-clocks.mdx`.
- Depends on B1.
- B2 and B4 must not both own `IA` at once. B2 owns `IA`; B4 does not touch it.

---

##### 2. Unmatched paybill money kept as customer balance, with an API

**What and who.** Paybill money that Senly cannot apply to an invoice in full goes into the customer's balance whenever the customer is known. Money with no known customer becomes visible and assignable through the API, events and Studio. Merchant apps and Studio use it; the end customer's next invoice spends it.

**Today.**

- PAY-1 is fixed. A paybill payment to a PAID or VOID invoice now settles through `confirmMatchedDarajaC2BPaymentOnce` (`api/routes/providers/daraja-c2b.ts:312`) and is auto-refunded (`invoices/settle-invoice.ts:164-189`, `DUPLICATE`/`OTHER`).
- Still parked as a bare `payment_receipts` row (`matched_invoice_id` and `payment_intent_id` null, no event, no ledger) by `settleC2BConfirmationBody` (`daraja-c2b.ts:698-740`). This covers the live route, Pull recovery (`recoverPulledC2BTransaction`) and the pull sweep (`payments/pull-sweeper.ts`):
  - (i) A partial amount to an OPEN invoice. `settlesC2BConfirmation` needs `amount_due === TransAmount` (`providers/daraja/process.ts:716-725`).
  - (ii) An amount above `amount_due` on an OPEN invoice.
  - (iii) A `BillRefNumber` that names no invoice (`findInvoiceByNumber`, `process.ts:799-811`).
  - (iv) Unverified receipts (`recordUnverifiedC2BConfirmation`, `daraja-c2b.ts:784`; marker in `raw_payload.verification`).
- (i)–(iii) reach Senly only when C2B validation is off or times out; validation rejects them with `C2B00012`/`C2B00013` (`process.ts:137-197`).
- `BillRefNumber` maps only to an invoice number. Payer MSISDNs are often masked (`payment_receipts.payer_phone_number_is_masked`), so phone matching is unreliable.
- No public route lists receipts, and `payment_receipts` has no prefix in `PREFIXES`.
- Studio reads receipts straight from the database:
  - `packages/studio/src/lanes/domain/read.ts:1942` classifies matched, claimed or unmatched.
  - `ui/src/routes/receipts/{list,detail}.tsx` shows "No invoice or payment intent claims this receipt."
- A refund needs `payment_intent_id`, so a parked receipt cannot be refunded through Senly at all.

**Approaches.**

|                 | What                                                                                                                                                                                                                  | Cost                                                | Trade-off                                                                                                                                                        |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A (recommended) | Crediting a receipt creates a SUCCEEDED payment intent without an invoice (`metadata.kind = "balance_funding"`, `provider_transaction_id = TransID`), links the receipt, and credits the balance (`PAYMENT_RECEIPT`). | One intent and one balance row per receipt, O(1).   | One extra intent per receipt. In return, refunds of that money reuse the Daraja reversal pipeline, the refundable math and the I11 and I12 invariants unchanged. |
| B               | Balance row that points at the receipt only; a new reversal path for refunding it.                                                                                                                                    | Same writes, plus a second reversal implementation. | No synthetic intent, but it duplicates the refund state machine, which carries most of the money risk.                                                           |
| C               | List and match API only (PAY-14 minimum); the merchant assigns receipts to invoices by hand.                                                                                                                          | Smallest.                                           | Does not keep the money as balance, which the issue asks for.                                                                                                    |

**Recommend A.**

**Design.**

- **Automatic, customer known** (cases i and ii). In `processC2BConfirmation` (`process.ts:799-821`), an OPEN or UNCOLLECTIBLE invoice whose number matches but whose amount differs returns `matched: true, partial: true`, and is no longer parked. `confirmMatchedDarajaC2BPaymentOnce` then, in its existing transaction:
  1. creates the balance-funding intent for the full `TransAmount`;
  2. calls `creditBalance(PAYMENT_RECEIPT)`;
  3. calls `applyBalanceToInvoice(invoice)` (a partial payment, or a full one with the surplus kept as balance);
  4. links the receipt to the invoice and the intent.

  The overpayment surplus stays as balance (Q2.1).

- **Unknown account** (case iii). The receipt stays unassigned. It now writes a durable `payment_receipt.unmatched` event in the same `atomicStateChange` (`daraja-c2b.ts:727`, today `event: () => null`).
- **Unverified** (case iv). Never credited. The receipt becomes creditable after verification relabels it.
- **Routes** (new `api/routes/payment-receipts/index.ts`, prefix `rcpt`):

| Route                                                                 | Purpose                                                                                                                                                                 | Errors                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /payment_receipts`                                               | Filters `status=matched,credited,unmatched,unverified`, `customer`, `created`.                                                                                          | —                                                                                                                                                                                                                                                                   |
| `GET /payment_receipts/:id`                                           | Public shape: amount, `receipt_number`, `account_reference`, payer name, masked phone, status, `invoice`, `customer`, `payment_intent`, `created_at`. No `raw_payload`. | —                                                                                                                                                                                                                                                                   |
| `POST /payment_receipts/:id/credit` `{ customer, apply_to_invoice? }` | Credits an unmatched receipt to a customer's balance through flow A. With `apply_to_invoice`, it applies it to that invoice. Idempotent through the partial unique.     | 404 `PAYMENT_RECEIPT_NOT_FOUND`; 409 `PAYMENT_RECEIPT_ALREADY_APPLIED` (context names the invoice or customer); 409 `PAYMENT_RECEIPT_UNVERIFIED` (agent `retry: after_wait`; action "Credit the receipt after the verification sweep confirms it with Safaricom."). |

- **Refunds of receipt money.** `POST /refunds` on a balance-funding intent debits the balance in the refund transaction (`refunds.from_balance boolean`, true and forced for these intents). The ledger posting is "refund paid out of balance money" (§0). It is refused with `CUSTOMER_BALANCE_INSUFFICIENT` when the money is already spent.
- **Events:** `payment_receipt.unmatched`, `payment_receipt.credited`, `customer_balance_transaction.created`. Receipt payloads carry the masked phone only (dependency on the PII retention design).
- **Studio:**
  - Receipt detail replaces the warning-only card with "Credit to customer" (customer picker, optional invoice).
  - The list filter gains Credited and Unverified.
  - Customer detail balance history links back to the receipt.
- **Docs:**
  - `customer-balance.mdx` gets a "Paybill money" section: partial, over and unknown-account payments, with the receipt routes.
  - `manual-setup.mdx` (the C2B setup section) states that with C2B validation off, such money goes to the balance.
- **Tests:**
  - `tests/payments/rail-stress.integration.test.ts:1125` (asserts parking today) changes to assert the balance.
  - New tests: partial, over, unknown and unverified, each with ledger conservation, plus 50 concurrent re-deliveries crediting once.

**Owner questions.**

- **Q2.1** Should paybill money above what an invoice owes stay as balance, or be auto-refunded like the STK path?
  - Default: balance. The customer sent it to the merchant on purpose, and a refund costs a reversal round trip.
  - Duplicates to PAID or VOID invoices keep today's auto-refund, which is approved (PAY-1 fix).
- **Q2.2** Should Senly accept a customer-level account reference (for example `customers.external_id` as `BillRefNumber`), so that unknown-invoice money finds its customer automatically?
  - Default: no. Today only invoice numbers are references. Yes adds about 3 agent-hours and a C2B validation rule.
- **Q2.3** Should Senly ever credit unverified receipts after a timeout?
  - Default: never.

**Size.** About 8 agent-hours, lane B3.

- Files: `providers/daraja/process.ts` (C2B section only), `api/routes/providers/daraja-c2b.ts`, new `api/routes/payment-receipts/index.ts` and its router registration, the refunds route (`api/routes/refunds/index.ts` `from_balance` gate), `schemas/versions/2026-08-27/api/payment-receipt.schema.ts` (new), Studio receipts files (`packages/studio/src/lanes/domain/{contract,read}.ts` receipts sections, `packages/studio/ui/src/routes/receipts/*`), `tests/payments/rail-stress.integration.test.ts`.
- Depends on B1.
- Shares `process.ts` with B4. B3 owns `process.ts`, and B4's one hunk (transaction status) lands after B3 merges.
- Overlaps DesignDunningMpesa's inbound-callback log: both read receipts. That lane should reuse the `rcpt` prefix and route file.

---

##### 3. Ledger entries for credit grants and disputes

**What and who.** Every money movement that changes what the merchant owes or holds gets a typed, balanced ledger group. That covers credit granted to a customer, credit spent, and payments that Safaricom reverses outside Senly, which is M-PESA's form of a dispute. Merchant finance teams and the reconciliation job use it, through Studio's ledger reads and the conservation job.

**Today.**

- `creditsGrantedPosting` has no caller (`ledger/postings.ts:150`).
- Meter credit grants come only from benefits (`benefits/grant-service.ts:116` → `insertCustomerMeterCredit`, `IA:10453`). They are counted in meter units (`customer_meter_credits.amount` bigint units) and have no money value.
- M-PESA has no chargeback or evidence process. The real "dispute" is a reversal Safaricom makes outside Senly:
  - The transaction status result maps it to `TransactionStatus.REVERSED` (`process.ts:120,595-604`). That updates only the `transactions` row: no intent, refundable amount, ledger or event changes.
  - `EventsEnum.TRANSACTION_REVERSED` is declared and has an idempotency key (`api/utils/generate-event-idempotency-key.ts:43`), but nothing emits it.
- `refunds.reason` is `REQUESTED_BY_CUSTOMER | DUPLICATE | FRAUDULENT | OTHER`. The refundable amount is `sumRefundAmountByPaymentIntent`.
- A refund reversal (a succeeded refund undone) has no reachable path: a Daraja Reversal result is final (p0-review LEDGER-3).

**Approaches (reversals).**

|                 | What                                                                                                                                                                             | Cost                                                                                                                         | Trade-off                                                                                        |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A (recommended) | Record an external reversal as a `refunds` row with reason `EXTERNAL_REVERSAL`, created directly as SUCCEEDED with no Daraja call. It posts through the existing refund builder. | One row and one group. Every refundable check (refund route `:257,500`, auto refunds, I9, I12) stays right with no new code. | A reversal shows in refund lists. The reason label distinguishes it.                             |
| B               | New `payment_reversals` (or `disputes`) table and a `payment_reversed` posting.                                                                                                  | New table, route and posting, plus every refundable check edited to subtract reversals.                                      | Clearer naming. Missing one of the four refundable checks would let a payment be refunded twice. |
| C               | Ledger posting only, on `transactions.status = REVERSED`.                                                                                                                        | Smallest.                                                                                                                    | Leaves the refundable amount wrong, so a later refund overpays.                                  |

**Approaches (credit grants).**

|                 | What                                                                                                                                                                                                                                                    | Cost                                                                                                                                                                       | Trade-off                                                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| A (recommended) | "Credit grant" means money credit in the customer balance. A merchant `ADJUSTMENT` uses `creditsGrantedPosting`, retargeted to `CUSTOMER_BALANCE`. Spending it posts the application group (§0). Meter credits stay in units, outside the money ledger. | O(1) per grant.                                                                                                                                                            | Prepaid meter-credit packs stay in `REVENUE` at capture instead of being deferred.                                         |
| B               | Also value meter credits in money: allocate the benefit's purchase price per unit, post `REVENUE`→liability at grant and back on consumption.                                                                                                           | A price allocation per grant and a FIFO valuation per consumption. Touches `benefits/grant-service.ts`, the consumption, revoke and void paths. About 12 more agent-hours. | Deferred-revenue accounting for credit packs. Needs a unit price that a product bundling several benefits does not define. |

**Recommend A for both.**

**Design.**

- **Credit grants.** `POST /customers/:id/balance_transactions` `{ amount, description?, metadata? }` with an `Idempotency-Key`. A positive amount is a grant; a negative amount is a debit (409 `CUSTOMER_BALANCE_INSUFFICIENT` past 0). The type is `ADJUSTMENT`. Ledger:
  - `creditsGrantedPosting` (DEBIT `REVENUE` / CREDIT `CUSTOMER_BALANCE`);
  - the new `creditsDebitedPosting` (the mirror);
  - spending: `balanceAppliedPosting`.

  Studio has the "Grant or debit" form (§0).

- **External reversals.**
  - Enum: `refunds.reason` gains `EXTERNAL_REVERSAL` (additive enum value).
  - Index: partial unique `(provider_reference) WHERE reason='EXTERNAL_REVERSAL'`.
  - Recording API: `POST /payment_intents/:id/external_reversals` `{ amount?, provider_reference, reversed_at? }` records the reversal. It makes no Daraja call.
    - `amount` defaults to the refundable remainder.
    - Over-amount: 400 `REFUND_AMOUNT_EXCEEDS_PAYMENT` (reused).
    - Intent not succeeded: 400 `REFUND_PAYMENT_INTENT_NOT_SUCCEEDED` (reused).
  - Automatic recording: when `processTransactionStatusResult` moves a COMPLETED transaction to REVERSED (`process.ts:595`), it records a full external reversal in the same transaction.
  - Ledger: `refundSettledPosting` with `refundTaxPortion`. For a balance-funding intent, it debits `CUSTOMER_BALANCE` down to 0, and any shortfall posts to `REVENUE`.
  - Events: `refund.created` and `refund.updated` (status SUCCEEDED), and `transaction.reversed` emitted for the first time.
  - The invoice stays PAID (Q3.2).
  - Studio: refund rows show "External reversal"; payment intent detail lists it.
  - Docs: an "External reversals" section in `customer-balance.mdx`. No refunds page exists today. It states that M-PESA has no chargeback dispute, only reversals.
- **Not built:** `refund_reversal`. Daraja reversal results are final, so the type would have no producer. It stays out until a provider needs it.

**Owner questions.**

- **Q3.1** Does "credit grants" mean money credit in the customer balance (A), or also meter-credit packs valued as deferred revenue (B)?
  - Default: A.
- **Q3.2** When Safaricom reverses a payment, does the paid invoice reopen (status OPEN, `amount_due` restored), or stay PAID with the event as the signal?
  - Default: stay PAID, with `transaction.reversed` as the signal; the merchant's app decides on access. Reopening adds about 3 agent-hours and a new invoice transition.
- **Q3.3** Model the reversal as a refund row (A), or as a separate "dispute" object for naming parity with card processors?
  - Default: refund row.

**Size.** About 6 agent-hours, lane B4.

- Files: `api/routes/payment-intents/index.ts` (new sub-route only), `api/routes/refunds/index.ts` (reason handling; coordinate with B3's `from_balance` hunk, B3 first), `providers/daraja/process.ts` (status-result hunk, after B3), `ledger/postings.ts` grant/debit builders (B1 lands them; B4 only calls them), Studio refunds/payment-intents labels (`packages/studio/ui/src/routes/payment-intents/*`, `lib/domain-labels.ts`).
- Depends on B1.

---

##### Lanes and order

| Lane                                                                     | Hours | Owns                                                                          | After                            |
| ------------------------------------------------------------------------ | ----- | ----------------------------------------------------------------------------- | -------------------------------- |
| B1 model, ledger, schema                                                 | 10    | §0 file list                                                                  | —                                |
| B2 proration → balance                                                   | 5     | `IA` (closing/cancel), `worker.ts`, subscriptions                             | B1                               |
| B3 receipts → balance + API                                              | 8     | `process.ts`, `daraja-c2b.ts`, payment-receipts route, refunds `from_balance` | B1                               |
| B4 credit grants + reversals                                             | 6     | payment-intents sub-route, refunds reason, status-result hunk                 | B1, then B3 for the shared files |
| B5 Studio (customer balance, receipts credit, invoice and refund labels) | 7     | `packages/studio/**` balance and receipts sections                            | B1 API shapes, B3 routes         |
| B6 docs (`customer-balance.mdx`, `test-clocks.mdx`, error entries)       | 3     | `apps/docs/**`                                                                | B2, B3, B4                       |

Total: about 39 agent-hours. B2 and B3 run in parallel after B1. B5 and B6 run in parallel with B4. No new dependencies.

Cross-group dependencies:

- **FixUpdatedAt:** `customers.balance` updates go through `runtimeOnUpdateNow`. The new table is immutable and has no `updated_at`.
- **DesignWebhooks:** PII retention for receipt payloads.
- **DesignDunningMpesa:** the inbound callback log shares receipts.
- **DesignMetering:** if Q3.1 = B, credit expiry and per-credit remainders interact with deferred revenue.

### A.time

#### Time zones: design for owner approval

Issue #250 lines: "Billing anchors in East Africa Time" (Subscriptions, audit SUB-21) and "Billing periods in the customer's time zone" (Metering, audit METER-13).
Code read at origin/dev `26665680`. Design only; nothing is built.

Both features share one mechanism, so they are written as A (the foundation) and B (built on A):

- **A. Billing anchors in East Africa Time.** Period math runs on the calendar of one IANA time zone instead of UTC. The library default is `Africa/Nairobi`.
- **B. Billing periods in the customer's time zone.** A customer can carry its own zone, and new subscriptions for that customer use it. This is the only part where daylight saving time (DST) matters, since EAT has none.

The zone used by a subscription resolves once, at creation, in this order:
`customer.time_zone` → `createSenly({ billingTimeZone })` → `"Africa/Nairobi"`.
The result is stored on the subscription as `billing_time_zone` and never re-read from the customer.

---

##### A. Billing anchors in East Africa Time

###### 1. What it is and who uses it

Renewal dates, trial ends and repeating-discount months follow the Kenyan calendar instead of the UTC calendar. Merchants see the effect in renewal dates and invoices. End customers see it in the date they are charged.

###### 2. Today

- `packages/senly/src/subscriptions/billing-period.ts`:
  - `addMonthsClamped` clamps the day of month on **UTC** fields (`getUTCDate`, `Date.UTC`, lines 5-21).
  - `nextBillingPeriodEnd` counts elapsed months on UTC fields (lines 53-56).
  - DAY and WEEK add fixed 24 h steps (lines 30-33).
- `billing_cycle_anchor` (`timestamptz`, `schema-registry/versions/2026-08-27/tables/subscriptions.ts:76`) is written at three sites in `db/adapters/internal-adapter.ts` (IA):
  - create, IA:6056-6092: `trialEnd = now + trialDays × 24 h`, then `anchor = trialEnd ?? now`;
  - resume with a restarted period, IA:6887-6895;
  - renewal `advanceSubscriptionPeriod`, IA:7146-7167, which always recomputes from the anchor, so a short month never shifts later months.
- `addUtcMonths` (IA:714-729) is a second copy of the month math. `discountCoversPeriod` (IA:731-747) uses it for REPEATING discounts.
- `test-clocks/limits.ts` uses `addBillingPeriods` for the "two billing periods" advance cap.
- `formatDueDate` (`queue/workers/worker.config.ts:1213-1218`) formats the "Due by" date in reminder emails with `Intl.DateTimeFormat("en-KE")` and no `timeZone`, so it prints the **server's** date.
- Proration (`calculateRemainingPeriodRatio`, IA:538-560) is a ratio of instants. It is correct in any zone and needs no change.
- Invoice `period_start` / `period_end` copy the subscription period (IA:3566-3571 and 3555-3560 for meter usage). They follow automatically.
- The API does not return `billing_cycle_anchor`. Interval changes are refused (`PRICE_BILLING_INTERVAL_MISMATCH`), so the anchor never moves on a plan change.

**The bug, prototyped on Node** (anchor 2027-01-31 00:30 EAT = 2027-01-30T21:30Z):

| Renewal | UTC math today (EAT date) | Zoned math (EAT date) |
| ------- | ------------------------- | --------------------- |
| 1       | 1 Mar 00:30               | 28 Feb 00:30          |
| 2       | 31 Mar 00:30              | 31 Mar 00:30          |
| 3       | 1 May 00:30               | 30 Apr 00:30          |

Only anchors whose EAT date differs from their UTC date are hit: local times 00:00-02:59 on days 29-31. February is then billed a day late, and 30-day months skip into the next month.

###### 3. Approaches

|     | Approach                                                                                                                                               | Cost                                                                                         | Main trade-off                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 1   | **Zoned wall-clock math in JS with `Intl.DateTimeFormat`** (read local parts of the anchor in the zone, add months or days to the parts, convert back) | O(1) per boundary. Measured 6 µs per call with one cached formatter per zone. No dependency. | About 60 lines of careful offset code. DST gaps and overlaps need an explicit rule. |
| 2   | Fixed +3 h shift: shift the instant, do UTC math, shift back                                                                                           | O(1), about 5 lines                                                                          | Exact for EAT only. Wrong for every DST zone, so B would need a rewrite.            |
| 3   | `temporal-polyfill` (`Temporal.ZonedDateTime.add({ months })`)                                                                                         | O(1), about 20 KB of dependency                                                              | A new dependency. `engines.node` is `>=24`, and Node 24 has no built-in Temporal.   |

Database `AT TIME ZONE` is rejected: the MySQL and SQLite adapters have no reliable tz database, and the math must match across adapters.

**Recommended: 1.** It has no dependency, runs the same on every adapter, and B reuses it unchanged. Option 3 can replace the helper once the supported Node line ships Temporal.

###### 4. Recommended design

**Helper.** A new file, `subscriptions/zoned-time.ts`:

- `zonedParts(instant, zone)`
- `fromZonedParts(parts, zone)`
- `addZonedMonths(anchor, n, zone)`
- `addZonedDays(anchor, n, zone)`

Rules:

- **Day clamping:** the anchor's local day clamps to the last day of the month. This matches today's behaviour and RFC 7529 `SKIP=BACKWARD`.
- **DST:** non-existent local times move forward by the gap, and ambiguous local times take the earlier instant. These are RFC 5545 §3.3.5 and Temporal `disambiguation: "compatible"`.
  - Example: a 02:30 New York anchor renews on 14 Mar 2027 at 03:30, then returns to 02:30 in April. Every boundary is computed from the anchor, never from the previous end.

**Changes to existing code:**

- `billing-period.ts`: `addBillingPeriods(anchor, interval, count, zone, periods)` and `nextBillingPeriodEnd(anchor, periodEnd, interval, count, zone)`.
  - MONTH and YEAR use zoned months.
  - DAY and WEEK use zoned calendar days. These are identical to 24 h in EAT; in DST zones the same local time is kept, so periods are 23 h or 25 h on DST days.
- Delete `addUtcMonths`. `discountCoversPeriod` takes the subscription zone.
- Trial end becomes `addZonedDays(now, trialDays, zone)`.

**Schema.**

- New column `subscriptions.billing_time_zone`: `column.string(length 64).notNull()`.
- Migration through `@senly/cli generate` adds it with backfill value `'UTC'` for existing rows, so live schedules do not move (owner question 2).
- Every insert writes the resolved zone; no runtime default applies.

**Options.**

- New option `billingTimeZone?: string` on `SenlyOptions` (`types/init.ts`), with the hover doc "Default IANA time zone for billing periods; `Africa/Nairobi` when unset."
- `createSenly` refuses an invalid zone at startup through the existing startup error.

**API.**

- Subscription responses gain two read-only fields: `billing_time_zone` (string) and `billing_cycle_anchor` (epoch seconds).
- The fields are additive within version `2026-08-27`. `subscription.*` webhooks carry them because the payload is the response object.
- No new request fields in A.

**Other code:**

- Test clocks: no API change. Renewals under a clock run the same zoned math. `limits.ts` uses the instance default zone.
- Emails: `formatDueDate` formats in the subscription zone, falling back to the customer zone, then the default.

**Studio.**

- `server/handshake.ts` passes the default zone next to `testClocks`.
- Subscription detail shows the period, the anchor and the zone name, formatted in the subscription zone.
- Invoice detail formats `period_start`–`period_end` in the zone of its subscription.

**Docs.**

- New page `apps/docs/content/docs/billing-periods.mdx` covering anchors, month-end clamping, the default zone, and DAY/WEEK across DST.
- `manual-setup.mdx` "Create billing": add the `billingTimeZone` option.

###### 5. Owner questions (most important first)

1. **Default zone when nothing is set:** `Africa/Nairobi` or `UTC`? _Proposed: `Africa/Nairobi`._
2. **Existing subscriptions:** backfill `'UTC'` (schedules stay exactly as today), or `'Africa/Nairobi'` (fixes them; one renewal can move by a day)? _Proposed: `'UTC'`._
3. **Renewal hour:** keep the exact sign-up time of day (a sign-up at 23:50 renews at 23:50, so the M-PESA prompt arrives at night), or snap anchors to a fixed local hour? _Proposed: keep the exact time. Quiet hours for prompts belong to the dunning/smart-retry design, which can read this zone._

###### 6. Size and files

About **6 agent-hours**. Files:

- `subscriptions/billing-period.ts` and new `subscriptions/zoned-time.ts`;
- `db/adapters/internal-adapter.ts` (IA:714-747, 6056-6092, 6887-6895, 7146-7167, subscription serializer ~IA:940);
- `schema-registry/.../tables/subscriptions.ts` plus the regenerated `generated/**` and `tests/support/schema.pg.sql`;
- `types/init.ts` and startup validation;
- `schemas/versions/2026-08-27/api/subscription.schema.ts` and the subscriptions route OpenAPI;
- `test-clocks/limits.ts` and `queue/workers/worker.config.ts`;
- tests: a unit table for clamping and DST, plus a test-clock integration test across 31 Jan EAT and 14 Mar 2027 New York;
- Studio `server/handshake.ts`, `ui/src/routes/subscriptions/detail.tsx`, `ui/src/routes/invoices/detail.tsx`, `ui/src/lib/domain-format.ts`;
- docs pages listed above.

Dependencies: none. IA is shared with every subscription lane, so A must not run beside another lane that edits those IA ranges.

---

##### B. Billing periods in the customer's time zone

###### 1. What it is and who uses it

A merchant app or Studio sets an IANA `time_zone` on a customer. Every subscription created afterwards bills that customer's periods, including metered usage windows, on that zone's calendar with DST handled. End customers abroad get renewals on their own local date.

###### 2. Today

- `customers` has no zone column (`tables/customers.ts`). The customer API (`schemas/.../customer.schema.ts`) has no zone field.
- Metered usage is summed over the subscription period (IA:3555-3560, 3616-3645). Once A lands, this window is zone-correct with no metering code change. The same holds for the `TIMESTAMP_IN_INVOICED_PERIOD` guard.
- `GET /meters/:id/usage` takes explicit `period_start` / `period_end` and stays as is.
- The Studio meter chart buckets events by **UTC** day (`ui/src/routes/meters/usage-series.ts` `dayOf`, plus `timeZone: "UTC"` in `usage-panel.tsx:44,50` and `usage-chart.tsx:19,26`).
- Billing in the customer's zone is an established practice; anchoring in UTC is the other common choice.

###### 3. Approaches

|     | Approach                                                                           | Cost                                                                  | Main trade-off                                                                                                                                               |
| --- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | **Customer field, snapshotted into `subscriptions.billing_time_zone` at creation** | One column on each table; zero extra reads at renewal                 | Changing the customer's zone affects only new subscriptions.                                                                                                 |
| 2   | Customer field read live at every renewal (Lago-style)                             | One column; one customer read per renewal (already loaded in IA:3549) | A zone edit moves the next boundary of every live subscription and creates one short or long period. Periods are not reproducible from the subscription row. |
| 3   | Zone only on `POST /subscriptions`, with no customer field                         | One column, one request field                                         | Each caller must pass it, and checkout-created subscriptions cannot.                                                                                         |

**Recommended: 1.** It is deterministic and auditable from one row, and test-clock results do not change after a customer edit. It also reuses A's column.

###### 4. Recommended design

**Schema.** New column `customers.time_zone`: `column.string(length 64)`, nullable. Null means the instance default applies.

**API.**

- `POST /customers` and `PUT /customers/:id` accept `time_zone`. It must be an IANA name, canonicalised through `Intl.DateTimeFormat().resolvedOptions().timeZone`. `PUT` accepts `null` to clear it.
- Fixed offsets such as `+03:00` are refused, so DST rules always come with the zone.
- The customer response gains `time_zone` (string or null). The `customer.updated` webhook carries it.
- Subscription create (route and checkout path, both through IA create) resolves the customer zone, then the default, into `billing_time_zone`.

**New error** in `@senly/errors`: `INVALID_TIME_ZONE`, 400, with `param: "time_zone"`.

- action: "Send an IANA time zone name such as Africa/Nairobi or Europe/London, or null to use the default zone."
- agent: "Do not resend this value; send an IANA time zone name from `Intl.supportedValuesOf("timeZone")`."

**DST.** Handled entirely by A's helper:

- MONTH and YEAR boundaries keep the local time-of-day, shifted forward through a spring gap.
- Proration stays exact because it divides by the real period length. A March period in New York is 1 h shorter, and the ratio uses that length.
- Tz rules come from the runtime's ICU data. Every boundary is recomputed from the anchor, so a runtime tzdata update applies to all future boundaries.

**Jobs.** No new jobs or schedulers. Renewal jobs already fire at `current_period_end`.

**Studio.**

- `customers/write.tsx`: a searchable time-zone field using the existing `@senly/ui` `combobox`, with the empty value labelled with the default zone.
- `customers/detail.tsx` shows the zone.
- The meter usage chart buckets days in the customer's zone when filtered to one customer, and in the default zone otherwise.

**Docs.**

- `billing-periods.mdx` gains a "Customer time zone" section.
- `metering.mdx` gets one line: usage periods follow the subscription's zone.
- `test-clocks.mdx` gets a recipe: a New York customer advanced across 14 Mar 2027.

###### 5. Owner questions (most important first)

1. **Editing a customer's zone:** new subscriptions only, or also re-anchor live subscriptions at their next renewal? _Proposed: new subscriptions only, with a way to change a live subscription's zone left out of this feature._
2. **Calendar billing:** should periods also be able to start on the 1st of each local month at 00:00, Lago "calendar" style? That would add a first partial period and its proration. _Proposed: no. Anniversary billing only, as today._

###### 6. Size and files

About **5 agent-hours**: 3 for the API and 2 for Studio. Files:

- `schema-registry/.../tables/customers.ts` plus the regenerated `generated/**` and `schema.pg.sql`;
- `schemas/versions/2026-08-27/api/customer.schema.ts`, `api/routes/customers/index.ts` (OpenAPI), and the IA customer create/update/serializer;
- the IA subscription create site (shared with A);
- `packages/errors/src/base-error-codes.ts`, `api-error-agent.ts` and `index.ts`;
- Studio `ui/src/routes/customers/write.tsx`, `customers/detail.tsx`, `meters/usage-series.ts`, `meters/usage-panel.tsx`, `meters/usage-chart.tsx`;
- docs `billing-periods.mdx`, `metering.mdx`, `test-clocks.mdx`.

**Depends on A** for the helper and `subscriptions.billing_time_zone`.

---

##### Lane split for both features (no file overlap)

- **Lane T-API**, one agent, about 8 h: all of A and B in `packages/senly` and `packages/errors`. One owner, because both edit IA create and the subscriptions table.
- **Lane T-Studio**, about 3 h: all Studio files above. It starts once the response fields are fixed (`billing_time_zone`, `billing_cycle_anchor`, `customers.time_zone`, handshake `billingTimeZone`).
- **Lane T-Docs**, about 1.5 h: the three docs pages plus `manual-setup.mdx`. Runs in parallel with T-Studio.

Cross-group contract:

- Dunning smart-retry timing (DesignDunningMpesa, already messaged) and meter credit expiry dates (DesignMetering) should read the subscription or customer zone through `zoned-time.ts` rather than add a second zone setting.

Unverified:

- That `workerd` (Studio's Cloudflare target) ships the full ICU zone data, if Senly core ever runs there.
- The exact generator output for a NOT NULL column with a backfill value.

### A.metering

#### Metering feature designs (issue #250)

Read from origin/dev `26665680`. Line numbers are in `packages/senly/src/db/adapters/internal-adapter.ts` (`IA`) unless a file is named.

**Build order:** M3 (stored per-credit remainder), then M1 (credit expiry), on one lane. M2 (aggregations) is independent and runs in parallel.

M1 needs M3 for two reasons:

- Expiry-first spending can only be replayed exactly if each consumption records which credits it drew from.
- The expiry sweep needs a per-credit remainder it can read without replaying the history.

---

##### M3. Stored per-credit remainder

###### 1. What it is

Each meter credit stores its unspent units, and each consumption stores which credits it drew from. With these, revoke, restore and void read a few rows instead of replaying the customer's whole credit history. Nobody sees it directly. Merchant apps see faster refunds, cancels and invoice voids for customers with many credit grants.

###### 2. Today

- **Tables.** `customer_meter_credits` (immutable grant rows) and `customer_meter_credit_consumptions` (immutable, one row per (invoice, meter), unique key `meter-credit:<invoice>:<meter>`). `customer_meter_credit_adjustments` is immutable and per credit, with reasons `benefit_grant_revoked`, `benefit_grant_restored` and `invoice_voided`. `customer_meter_credit_balances` holds `available` and `sequence`, and its row acts as the lock. All amounts are `bigint`, and the credit, consumption and adjustment rows carry `balance_sequence`.
- **Consume** (`consumeMeterCreditsForInvoice`, IA:2994; called by renewal at IA:3769): locks the balance and debits `available`. This is O(1), and it never records which credit it spent.
- **Revoke and restore** (`revokeMeterCreditsForGrant` IA:10428, `restoreMeterCreditsForGrant` IA:10407; callers `grant-service.ts:484` and `:94`): each call runs `replayMeterCredits` (IA:2817). The replay:
  - reads every credit, consumption and adjustment row of the (customer, meter) in pages of 500 (`findEveryRow`, IA:2787, offset paging);
  - sorts them by `(balance_sequence, created_at, id)`;
  - re-runs oldest-first spending to work out `remaining`, `taken`, `restores` and `consumedFrom`.
- **Void** (`restoreMeterCreditsForInvoice`, IA:2932; called by invoice void at IA:8428): runs the same replay once per meter on the invoice.
- **Cost.** The time is O(R log R), with R = all credit, consumption and adjustment rows for that customer and meter. Offset paging adds O(R²/500) rows scanned. All of it runs **under the balance lock**, so renewals for that customer and meter wait behind it. The cost grows without bound for top-up-heavy customers. Example: 10,000 grants and 10,000 consumptions mean 40 page queries plus a 20,000-row sort on every refund [INFERENCE: no benchmark run].

###### 3. Approaches

|       | Approach                                                                                                     | Revoke / restore         | Void                             | Consume (renewal)                                  | Trade-off                                                                   |
| ----- | ------------------------------------------------------------------------------------------------------------ | ------------------------ | -------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------- |
| A     | Replay checkpoint: per-credit remainders as JSON on the balance row at a sequence; replay only rows after it | O(rows since checkpoint) | same                             | O(1) + checkpoint upkeep                           | Replay code and ordering subtleties stay. The JSON grows with credit count. |
| B     | Allocation rows only (immutable); remainder = `amount − Σalloc + Σadj` per credit by indexed SUM             | O(rows of one credit)    | O(allocs of one consumption)     | **O(all rows)**: must find credits with units left | Moves the replay cost onto every renewal                                    |
| **C** | **Allocation rows + stored remainder row per credit, both written under the balance lock**                   | **O(1)**                 | **O(allocs of the consumption)** | **O(live credits)**, partial index                 | Adds two tables and a mutable cache that must stay equal to the ledger      |

**Recommend C.**

- It is the only approach where every path is bounded by the rows it touches.
- It keeps the immutable ledger rows. The remainder row is a cache that the existing replay can rebuild exactly.
- It records spending order instead of inferring it, which M1 needs.

###### 4. Design

**Schema** (registry `2026-08-27`, hand-mirrored to the generated drizzle files and `tests/support/schema.pg.sql`, lock recomputed, per `docs/standards/data.md` §How the schema changes):

- New table `customer_meter_credit_allocations` (immutable):
  - columns: `id`, `consumption_id` (FK consumptions), `customer_meter_credit_id` (FK credits), `customer_id`, `meter_id`, `amount bigint > 0`, `created_at`;
  - unique `(consumption_id, customer_meter_credit_id)`;
  - index on `customer_meter_credit_id`.
- New table `customer_meter_credit_remainders` (`undeletable()`, one row per credit):
  - `customer_meter_credit_id` (PK and FK), `customer_id`, `meter_id`;
  - `remaining bigint ≥ 0`, `revoked bigint ≥ 0` (units taken by revokes since the last restore), `restores integer ≥ 0`;
  - `balance_sequence` (copied from the credit, used for spending order), `updated_at`;
  - partial index `(customer_id, meter_id, balance_sequence, customer_meter_credit_id) WHERE remaining > 0`.
- The consumption row stays one row per (invoice, meter). Its unique key still guards the race between two renewals.

**Adapter (IA credit block, 2751–3027 and 10396–10484):**

- **Grant** (`insertCustomerMeterCredit`): also inserts the remainder row with `remaining = amount`.
- **Consume:** under the lock, reads remainder rows with `remaining > 0` in spending order. It draws `min(remaining, left)` from each, inserts one allocation per credit used, and updates each remainder with a relative `remaining = remaining - $n`. The debit to `available` is unchanged.
- **Revoke:** `take = remaining`. It writes `remaining = 0, revoked = revoked + take` and the existing negative adjustment. The idempotency key keeps the `restores` count from the remainder row.
- **Restore:** `give = revoked`. It writes `remaining += give, revoked = 0, restores += 1` and the existing positive adjustment.
- **Void:** reads the allocations of the invoice's consumptions. For each one, it adds back the allocated units (`invoice_voided` adjustment, `remaining += amount`). The rule "re-revoke when the grant is no longer GRANTED" (IA:2978–2989) is unchanged.
- `replayMeterCredits` and `findEveryRow`'s use for credits are deleted from `src`. The replay moves into a test helper as an oracle, and every credit test asserts `available == Σ remaining` and `remainder == oracle`.
- No API, webhook, Studio or docs change.

###### 5. Owner questions

1. **Do any databases already hold credit rows that must keep working after upgrade?** This applies to rows created before the remainder table existed. The generated migration creates empty tables and cannot backfill them, so those credits would read as 0 remaining.
   - _Default:_ no. `@senly/core` is not on npm (registry 404), and the earlier `balance_sequence` ruling also skipped a backfill. Clean cutover; the replay is deleted.
   - If yes, the first lock of a (customer, meter) with no remainder rows replays once and writes them. This keeps the replay code in `src`.

###### 6. Size and files

- **About 7 agent-hours.**
- **Files:** IA credit block only; two new registry table files plus `tables/index.ts` and `manifest.ts`; generated drizzle `pg/tables/*` and `schema.ts`; `types/db/schema/db.ts`; `db/hooks/model-map.ts`; `schemas/schema-version-lock.json`; `tests/support/schema.pg.sql`; `tests/benefits/grant-revoke-races.integration.test.ts` and a new remainder test.
- **Dependencies:** none. M1 depends on it.

---

##### M1. Credit expiry dates on meter credits

###### 1. What it is

A credits benefit can say its units expire a set number of days after they are granted. Expired units stop offsetting usage and leave the balance.

- Merchant apps set it on the benefit and read it from customer state.
- Studio shows it on the benefit form and on the customer's benefits.
- End customers see fewer credits after the expiry date.

###### 2. Today

- Credits come only from `CREDITS` benefits: properties `{ meter_slug, units }` (`schemas/versions/2026-08-27/api/benefit.schema.ts:54-59`), granted in `grant-service.ts:92-123`. There is no direct credit-grant API.
- No expiry column, no expiry job, and no consumption priority. Spending is oldest grant first (IA:2845). The audit gap is METER-13 and baseline S16, from `~/Desktop/billing-refs/senly-audit/audit-metering.md:255-257`.
- Credits are **units, not money**. No ledger posting exists for them, so expiry posts none.
- **Reads:**
  - `getMeterUsage` (IA:10353) returns `available_credits` from `balances.available` and `billable_usage = measured − available`.
  - Customer state `CREDITS` entries return `units` and `available` (`benefits/customer-state.ts:222-233`, `customer-state.schema.ts:48-53`).
  - Studio shows them in `ui/src/routes/customers/current-benefits.tsx` and the meter usage panel.
- **Reference.** Common practice: a credit grant carries `expires_at` and applies to an invoice only when the invoice `period_end` is before `expires_at`. Grants are spent in this order: priority, then earliest expiry, then created date. A void that reinstates units after expiry expires them immediately.

###### 3. Approaches

|       | Approach                                                                                                                                                                | Cost                                                                         | Trade-off                                                                                                                                       |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| A     | **Lazy only:** skip expired credits at consume time; reads filter by `expires_at`                                                                                       | No job. Each read is O(live credits).                                        | `balances.available` and the adjustment ledger never show the expiry. Revoke after expiry needs extra rules.                                    |
| **B** | **Sweep + consume-time eligibility:** a scheduled job writes a `credit_expired` adjustment under the balance lock; consumption also skips credits that are not eligible | Sweep O(credits expiring per tick) through an index; consume O(live credits) | One more scheduler (16 in total) and a new test-clock due event. Billing is exact even when the sweep lags.                                     |
| C     | Delayed BullMQ job per credit at `expires_at`                                                                                                                           | O(1) per credit                                                              | Jobs are lost when Redis is flushed, and test clocks would need a second path. Rejected by the jobs standard: rows, not job ids, are the guard. |

**Recommend B.**

- The ledger and `available` record the expiry.
- Billing never depends on when the sweep runs.
- Test clocks expire credits at the exact frozen time.

###### 4. Design

**Schema** (on top of M3):

- `customer_meter_credits` adds `expires_at timestamptz null`. It is immutable and holds the grant's terms.
- `customer_meter_credit_remainders` adds a copy of `expires_at` and `test_clock_id` (copied from the customer, the same denormalisation invoices use).
- The spending index becomes `(customer_id, meter_id, expires_at NULLS LAST, balance_sequence, id) WHERE remaining > 0`.
- New sweep index `(expires_at) WHERE remaining > 0 AND test_clock_id IS NULL`.
- The adjustment reason check adds `credit_expired`.
- All columns are nullable or new, so no data migration is needed.

**API:**

- `creditsBenefitPropertiesSchema` adds `expires_days: int 1..3650`, optional. This mirrors `LICENSE_KEYS.expires_days`.
- At grant time, `expires_at = now() + days`, using the customer's clock (test-clock aware). Restore keeps the original `expires_at`.
- Customer state `CREDITS` entries add `credits: [{ grant_id, remaining, expires_at | null }]`, the same per-grant array shape as `license_keys`. `available` becomes units that have not expired at `now()`.
- `GET /meters/:id/usage`: `available_credits` counts only credits with `expires_at` null or after the queried `period_end`, so `billable_usage` matches what renewal will bill.
- Events: expiry emits the existing `customer.state_changed` (`benefits/state-changed.ts`) in the same transaction. There is no new error code.

**Rules:**

- **Spending order:** earliest `expires_at` first, then credits with no expiry, then `balance_sequence`, then id.
- **Eligibility:** a credit offsets an invoice only when `expires_at` is null or `meterPeriod.end < expires_at`.
- **Expire:** under the balance lock, `take = remaining` when `expires_at ≤ now()`. It writes `remaining = 0`, `available -= take` and a `credit_expired` adjustment with key `meter-credit-expire:<credit>:<balance sequence>`. A rerun finds `remaining = 0` and writes nothing.
- **Revoke after expiry** takes 0. **Restore and void after expiry** add the units back, then expire them in the same transaction.

**Jobs:**

- New scheduler `meter-credit-expiry-sweep` on the subscription queue, running every 60 s. It handles at most 100 rows per run (`SCHEDULED_CHECK_BATCH_LIMIT`) and is added to `removeScheduledJobs`.
- Test clocks get a new `TestClockDueEvent` `{ type: "meter_credit_expiry", at, credit_id }`. It is found in `findNextTestClockEvent` (IA:12378) and handled in `test-clocks/advance.ts` `runDueEvent`, which calls the same expire function.

**Studio:**

- `benefits/benefit-form.ts`: `CREDITS` gains the existing `expiresDays` field ("Expires after").
- `customers/current-benefits.tsx`: each credit grant row shows its remaining units and expiry date.

**Docs:**

- `metering.mdx` gets a new section "Meter credits": spending order, expiry, and revoke, restore and void after expiry.
- `test-clocks.mdx` §Prepaid credits gets one line saying credits expire as the clock passes their date.
- `docs/standards/jobs.md` changes its scheduler count from 15 to 16.

###### 5. Owner questions

1. **Should subscription credits be granted again every billing period?** This is METER-12. It is not in #250, and the lane-M report found no promise of it in the docs. Without it, expiring subscription credits never come back.
   - _Default:_ not in this feature. `expires_days` is for one-time packs and promotional grants, and the docs say so.
2. **Should a credit that expires during a period still cover that period's usage?** Example: units that expire on the 20th, on a period that ends on the 30th.
   - _Default:_ no; the period must end before the expiry. The alternative is to split usage by event time, which METER aggregations such as MAX cannot do.
3. **Should expiry send its own webhook event, `meter_credit.expired`, with credit, units and grant?**
   - _Default:_ no. Use `customer.state_changed` only. A merchant app re-reads customer state.

###### 6. Size and files

- **About 9 agent-hours.**
- **Files:**
  - core: IA credit block, `getMeterUsage`, `findNextTestClockEvent`; tables `customer-meter-credits.ts`, `customer-meter-credit-remainders.ts`, `customer-meter-credit-adjustments.ts`; `benefit.schema.ts`, `grant-service.ts`, `customer-state.ts`, `customer-state.schema.ts`;
  - jobs and test clocks: `queue/scheduler.ts`, `queue/workers/worker.config.ts`, `queue/workers/worker.ts`, `types/queues.interface.ts`, `types/context/index.ts`, `test-clocks/advance.ts`;
  - Studio: `ui/src/routes/benefits/benefit-form.ts`, `customers/current-benefits.tsx`, `customer-state-view.ts`, `src/lanes/domain/contract.ts` (benefit properties);
  - docs: `metering.mdx` (section "Meter credits"), `test-clocks.mdx`, `docs/standards/jobs.md`;
  - generated drizzle, `schema.pg.sql`, lock.
- **Depends on M3.** If the ledger-group design starts posting meter credit grants as money (`creditsGrantedPosting`, `ledger/postings.ts:150`), expiry then needs a breakage posting. That is not needed today.

---

##### M2. `UNIQUE_COUNT`, `MIN` and `AVG` meter aggregations

###### 1. What it is

Three new meter aggregations for a period:

- `UNIQUE_COUNT`: the number of distinct values of a property, such as active users.
- `MIN`: the lowest value.
- `AVG`: the mean, rounded to a whole unit.

Merchant apps create these meters and prices through the API. Studio offers them in the meter and price forms and charts them. End customers are billed on them.

###### 2. Today

- **Enum.** `meters.aggregation` and `prices.usage_aggregation` share the Postgres enum `usage_aggregation_type` with values `COUNT, SUM, MAX, LAST_DURING_PERIOD, LAST_EVER` (`tables/meters.ts:19-25`, `tables/prices.ts:46-50`). It is mirrored in `@senly/shared` `UsageAggregation` (`shared/src/constants.ts:77-83`), in the OpenAPI enums (`api/routes/products/index.ts:255-260`, `:596-601`) and in Studio (`src/lanes/domain/contract.ts:2536-2542`, `ui/src/routes/meters/write-form.ts:44-51`, `ui/src/routes/prices/price-form.ts:50-56`, `ui/src/routes/meters/usage-series.ts:55-121`).
- **Meter events.** `usageEventsForMeter` (IA:2612) loads every event of the customer and period into memory, in id-keyset pages of 1,000. `aggregateUsageEvents` (IA:1625) filters them in JS (`isJsonSubset`) and reads numeric values with `readMeterProperty` (IA:1609), which keeps only non-negative safe integers.
- **Usage records.** `aggregateUsageRecords` (IA:1719) aggregates usage records on licensed `TIERED`/`VOLUME` prices.
- **Price check.** `validateMeteredPrice` (IA:3029) requires a price's aggregation to match its meter's.
- **Cost today.** Time is O(n) and memory is O(n) rows for **every** aggregation. Roughly, 1M events in one customer-period is about 1,000 queries and on the order of 1 GB of JS objects [INFERENCE: not measured].

###### 3. Approaches

|       | Approach                                                           | Cost                                                                                                                                                                       | Trade-off                                                                                                                                                                                                 |
| ----- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A** | **Extend the in-memory aggregator**                                | O(n) time, already paid. `UNIQUE_COUNT` adds an O(u) `Set`, about 80 B per distinct value: 1M distinct values ≈ 80 MB, about +10% over the rows already loaded [INFERENCE] | No adapter work. Exact. Same JSON filter semantics as the other aggregations. Scale ceiling unchanged.                                                                                                    |
| B     | SQL pushdown (`count(distinct properties #>> path)`, `min`, `avg`) | O(n) in the database, O(1) app memory                                                                                                                                      | Needs a new JSON-path aggregate in the Drizzle and Kysely adapters, and the containment filter must match `isJsonSubset`. Worth doing only if every aggregation moves, which is a separate scale project. |
| C     | Ingest-time rollups (per day distinct sets, min, sum, count)       | O(1) at billing                                                                                                                                                            | Breaks when a meter's filter or property is edited and when events arrive late (up to 35 days). Distinct sets do not merge cheaply. Rejected.                                                             |

**Recommend A.** It matches the existing pipeline at about 10% extra memory for `UNIQUE_COUNT`. B is the path when one customer-period passes about 1M events, and it should cover all eight aggregations together.

###### 4. Design

**Schema:**

- Append `UNIQUE_COUNT`, `MIN`, `AVG` to `usage_aggregation_type` in both table files. The diff engine emits `alter type … add value` (`packages/schema/src/engine/diff/plan.ts:223-241`), and MySQL re-declares the enum by label.
- The existing property check already requires `aggregation_property` for every non-`COUNT` value.
- `UNIQUE_COUNT` (not `UNIQUE`) follows Lago's name and says what it returns.

**Aggregation rules (meter events):**

- `MIN`: the lowest value, or 0 when no event has a value.
- `AVG`: `Σ values / count`, using a BigInt sum, rounded half-up to a whole unit (`floor((2·sum + count) / (2·count))`), or 0 when no event has a value.
- `UNIQUE_COUNT`: the number of distinct values in the period. A value is a string or a safe integer, compared by text form, so `"42"` and `42` are one value, as with Lago's and Polar's `->>` extraction [INFERENCE for Polar]. Other types are skipped, as non-numeric values are today.
- `UNIQUE_COUNT` counts within the period only, like `LAST_DURING_PERIOD`.

**Usage records** (`aggregateUsageRecords`):

- Add `MIN` and `AVG` with the same rules.
- `UNIQUE_COUNT` has no meaning on reported quantities. A price without a meter and with `usage_aggregation: UNIQUE_COUNT` is refused with a new error, `USAGE_AGGREGATION_NEEDS_METER` (400). Its action: "Use COUNT, SUM, MAX, MIN, AVG, LAST_DURING_PERIOD or LAST_EVER on a price billed from usage records, or bill unique values through a meter with a metered price." The agent block is `retry: "none"`, `needs_customer: false`.

**API:**

- Zod enums come from `UsageAggregation`.
- The products route's hand-written OpenAPI enums (two places) get the three values.
- No new webhook events.

**Studio:**

- `meterAggregationSchema` adds the three values.
- Meter form labels: "Unique count", "Min", "Average".
- Price form labels: "Unique values", "Minimum", "Average".
- `usage-series.ts` `customerFigure` adds the three cases; today any unknown aggregation falls into the "latest" branch.
- `figureLabel` adds "Unique <property>", "Lowest <property>" and "Average <property>".
- The daily chart shows per-day figures. The period total uses all period events, so a period's unique count is not the sum of its days. That is already true of `MAX`.

**Docs:** `metering.mdx` gets a new section "Aggregations", one line per aggregation with its empty-period value and the `AVG` rounding.

###### 5. Owner questions

1. **How should `AVG` round?**
   - _Default:_ half-up to a whole unit, once per period.
   - Decimal quantities would need non-integer invoice quantities everywhere, a much larger change.
   - Up or down rounding is a one-line change.
2. **Which value types does `UNIQUE_COUNT` count?**
   - _Default:_ strings and integers, compared by text (`"42"` = `42`).
   - The alternative counts `"42"` and `42` as two values.
3. **Should `MIN` and `AVG` also be allowed on usage-record prices** (licensed `TIERED`/`VOLUME`)?
   - _Default:_ yes. Only `UNIQUE_COUNT` is refused there.

###### 6. Size and files

- **About 6 agent-hours.**
- **Files:**
  - core: `shared/src/constants.ts`; `tables/meters.ts`, `tables/prices.ts`; generated drizzle `pg/enums.ts`; `schema.pg.sql`; lock; IA:1607-1737 (aggregators) and the price checks near `validateMeteredPrice` (IA:3029); `api/routes/products/index.ts` (OpenAPI enums); `packages/errors/src/base-error-codes.ts`, `api-error-agent.ts`;
  - Studio: `src/lanes/domain/contract.ts`, `ui/src/routes/meters/write-form.ts`, `usage-series.ts`, `ui/src/routes/prices/price-form.ts`;
  - docs: `metering.mdx` (section "Aggregations").
- **Overlap with the M3/M1 lane:**
  - IA is touched in different hunks.
  - `metering.mdx` gets different sections.
  - Studio `contract.ts` changes the meter enum versus the benefit properties.
  - `schema.pg.sql` and `schema-version-lock.json` overlap in a mechanical way: whichever lands second recomputes the lock.
- **Dependencies:** none.

### A.webhooks

#### Webhooks group: design for owner approval

Issue #250, group "Webhooks". Code read at origin/dev `2666568`. Sources: `audit-ledger.md` LEDGER-12 and LEDGER-13 (`p0-review.md` has no webhook rulings), `docs/standards/security.md` §Outgoing webhooks, `jobs.md`, `logging.md` §PII masking, Standard Webhooks spec 1.0.0 (`main`, lines 198, 215, 256, 281–286).

Three features:

- W-A: per-endpoint signing secrets, secret rotation and auto-disable.
- W-B: `410 Gone` and `Retry-After` handling.
- W-C: PII retention for webhook payloads and delivery logs.

W-A and W-B share the same worker code and endpoint columns, so they ship as one schema change.

---

##### W-A. Per-endpoint signing secrets, rotation and auto-disable

###### 1. What it is

Each webhook endpoint gets its own `whsec_` signing secret. Secrets rotate with an overlap window, during which each delivery carries two signatures. Senly disables an endpoint that keeps failing. Merchant apps use it through the API, and merchant engineers use it in Studio. Receivers' verification code does not change.

###### 2. Today

- **Signing:** every endpoint is signed with one instance secret. The worker signs with `webhookSecret` (`queue/workers/worker.config.ts:527`), which comes from `options.secret ?? SENLY_WEBHOOK_SECRET` (`context/create-payment-context.ts:185`). The same secret also signs benefit-portal tokens, keys the STK prompt limit HMAC, authenticates the tunnel and seals plugin OAuth tokens (`security/secret-box.ts`).
- **Header format:** `packages/webhooks/src/index.ts` `sign`/`webhookDeliveryHeaders` emit one `v1,` signature. `verify` already accepts a space-separated list (`:283`).
- **Endpoint table:** `webhook_endpoints` has `is_active`, but no secret, failure or disable columns (`schema-registry/versions/2026-08-27/tables/webhook-endpoints.ts`).
- **Stale job data:** the worker never re-reads the endpoint. Job data carries the URL and the full payload captured at event time (`queue/queues/jobs.ts:54-67`), so queued deliveries still go to a deactivated endpoint or an old URL.
- **Circuit breaker only:** each endpoint has an opossum breaker (`circuit-breaker/webhook-circuit-breaker.ts`). Nothing disables an endpoint. A final failure only logs at error level (`queue/workers/webhook-delivery-log.ts`).
- **Endpoint routes:** `api/routes/webhooks/index.ts` has POST/GET/PUT/DELETE/list. The create description tells readers to verify with "the same shared secret" (`:76-77`).
- **Studio:** `studio/ui/src/routes/webhooks/{list,detail}.tsx` show endpoints read-only with an Active/Inactive badge. The only write action is delivery replay (`studio/src/lanes/domain/write.ts:569`).

###### 3. Approaches

**Secrets:**

|        | Approach                                                                                                                               | Cost                                                                              | Main trade-off                                                                                             |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| S1     | Derive the key with HKDF(instance secret, endpoint id, version). Store only a version number.                                          | O(1) per send; no secret storage                                                  | A secret cannot be imported. Changing the instance secret rotates every endpoint at once with no overlap.  |
| **S2** | Store a random 32-byte secret per endpoint, sealed with the existing `sealSecret` (AES-256-GCM, key from HKDF of the instance secret). | O(1) per send: one HKDF plus one AES-GCM open per active secret, about tens of µs | Changing the instance secret makes sealed secrets unreadable. Plugin OAuth tokens already have this limit. |
| S3     | Store a random secret in plaintext (Polar).                                                                                            | O(1)                                                                              | Anyone with read access to the database can forge webhooks to every receiver.                              |

**Auto-disable rule:**

|        | Approach                                                                                                                                               | Cost                                                                          | Main trade-off                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | ------------------------------------------------------------- |
| D1     | Disable after N consecutive failed attempts (Polar: 10).                                                                                               | O(1)                                                                          | A 10-minute outage under burst traffic disables the endpoint. |
| **D2** | Disable when the endpoint has failed continuously for at least H hours and at least N attempts. Stored as `failing_since` plus `consecutive_failures`. | O(1); one conditional update per failure and zero writes on healthy successes | A low-traffic endpoint takes longer to be disabled.           |
| D3     | Failure rate over the last N deliveries, queried from `webhook_deliveries`.                                                                            | O(N) indexed read per failure                                                 | Extra query on the hot failure path.                          |

**Recommended: S2 + D2.**

- S2 meets the spec's "random secret, unique per endpoint" rule. It allows importing a secret, and it reuses `secret-box.ts`, so no new dependency is needed.
- D2 matches the common "failing for days" rule and does not fire on short bursts.

###### 4. Recommended design

**Schema (`webhook_endpoints`):**

- New columns:
  - `secret_sealed text null`
  - `previous_secret_sealed text null`
  - `previous_secret_expires_at timestamptz null`
  - `disabled_reason` enum `webhook_endpoint_disabled_reason` (`manual|gone|failing`, lower case like `event_shape`), null
  - `disabled_at timestamptz null`
  - `failing_since timestamptz null`
  - `consecutive_failures integer not null default 0` (non-negative)
  - `throttled_until timestamptz null` (used by W-B)
- No backfill. `secret_sealed IS NULL` marks a legacy endpoint, which keeps signing with the instance secret until it is rotated, so existing receivers keep working.
- Migration: additive columns and one enum, applied with `@senly/cli generate`/`migrate`. The repo steps in `data.md` §How the schema changes apply: registry, generated drizzle, `schema.pg.sql`, version lock.

**Signing:**

- New `packages/senly/src/webhooks/endpoint-secrets.ts` exports `signingSecrets(endpoint, instanceSecret, now): string[]`. It returns the current secret plus the previous one while `previous_secret_expires_at > now`. A legacy endpoint gets `[instanceSecret]`, plus the new secret during its first rotation overlap.
- `webhookDeliveryHeaders({ secrets: string[] })` signs with each secret and joins the results with spaces. This follows the spec's rotation rule, and `verify` already handles the list.
- If a sealed secret will not open (the instance secret changed), the delivery stays retryable and logs `webhook.secret_unreadable` at error level. This failure does not count toward auto-disable.

**Send path:**

- Job data shrinks to `{ delivery_id, endpoint_id }`.
- The worker loads the delivery and its endpoint by primary key (one new adapter call, `findWebhookDeliveryForSend`).
- If the endpoint is deleted or inactive, the worker marks the delivery `FAILED` with "Webhook endpoint disabled before delivery" and does not retry.
- The worker posts to the endpoint's current `url` and writes that URL to the delivery row.
- This removes the payload and phone numbers from Redis job data (`jobs.md:149`). Old queued jobs still work, because the worker ignores their extra fields.

**Failure tracking:**

- After each real attempt (an HTTP response or a network error, but not breaker-open or secret-unreadable), the adapter runs `recordWebhookEndpointFailure`:
  - `increment(consecutive_failures)`
  - `failing_since = now`, written only when `failing_since IS NULL`
- On success, the adapter resets both columns, but only when the endpoint row read at send time shows `failing_since` set.
- When `now - failing_since >= autoDisable.afterHours` and `consecutive_failures >= autoDisable.minFailures`, the endpoint is disabled with reason `failing`.

**Disable (shared with W-B's 410):**

- `disableWebhookEndpoint(id, reason)` runs inside `atomicStateChange`:
  - a conditional update `is_active=true → false` that sets `disabled_reason` and `disabled_at`;
  - an `updateMany` that marks the endpoint's `PENDING`/`RETRYING` deliveries `FAILED` with "Endpoint disabled: …";
  - a new event `webhook_endpoint.disabled`, with data `{ webhook_endpoint, reason, failing_since, last_status_code }` and idempotency key `webhook_endpoint.disabled:<id>:<disabled_at ms>`;
  - an audit log entry with actor `SYSTEM`;
  - an error-level log `webhook.endpoint_disabled`, which feeds alerts (`logging.md:54`).
- The row-by-row loop in `deleteWebhookEndpoint` (`internal-adapter.ts:11363`) moves to the same `updateMany`.
- A manual `PUT is_active:false` sets reason `manual` and fails queued deliveries the same way.
- `PUT is_active:true` clears `disabled_*`, `failing_since`, `consecutive_failures` and `throttled_until`. Missed deliveries are not replayed automatically.

**API:**

- `POST /webhook-endpoints`:
  - Optional `secret` field (`whsec_` + base64 of 24–64 bytes) for importing an existing secret; when omitted, Senly generates 32 bytes with CSPRNG.
  - The 201 body adds `secret` once.
- `GET /webhook-endpoints/:id/secret` returns:
  ```
  { object: "webhook_endpoint_secret", endpoint_id: "we_…", secret: "whsec_…", previous_secret_expires_at }
  ```
  A legacy endpoint gets 409 `WEBHOOK_ENDPOINT_SECRET_SHARED`, so the instance secret is never revealed.
- `POST /webhook-endpoints/:id/rotate_secret`:
  - Body: `{ expires_in_hours?: 0..168 (default 24), secret?: "whsec_…" }`.
  - Accepts `Idempotency-Key` through `claimIdempotencyRecord`.
  - Returns the `webhook_endpoint_secret` object.
  - A second rotation inside the window drops the older previous secret. `expires_in_hours: 0` revokes the old secret immediately.
- New fields on the endpoint response:
  - `shared_secret: boolean`
  - `previous_secret_expires_at`
  - `disabled_reason`
  - `disabled_at`
  - `failing_since`
  - `throttled_until`

  The response never includes the secret itself.

- New errors in `@senly/errors` (`base-error-codes.ts` + `api-error-agent.ts`):
  - **`WEBHOOK_ENDPOINT_SECRET_SHARED` (409).** Action: "Rotate the secret with POST /webhook-endpoints/:id/rotate_secret; the endpoint signs with SENLY_WEBHOOK_SECRET until then." Agent retry: `never`.
  - **`INVALID_WEBHOOK_SECRET` (400).** Action: "Send a secret of the form whsec_ plus base64 of 24 to 64 random bytes, or omit secret." Agent retry: `never`.
  - **`WEBHOOK_ENDPOINT_DISABLED` (409)**, returned on replay to a disabled endpoint. Action: "Enable the endpoint with PUT /webhook-endpoints/:id { is_active: true }, then replay the delivery." Agent retry: `never`.
- `createSenly({ webhooks: { autoDisable: { afterHours: 120, minFailures: 10 } | false } })`.

**Studio:**

- Endpoint detail:
  - Badge: "Disabled · returned 410 Gone", "Disabled · failing since …" or "Inactive".
  - Fields: "Signing secret" (masked, with Reveal and Copy; "Shared instance secret" for legacy endpoints), "Previous secret expires" and "Failing since".
  - Actions: "Rotate secret…" (dialog with an expiry choice: Now, 1 hour, 24 hours, 7 days) and "Enable endpoint".
- Endpoint list: status tone per reason.
- The Studio lane runs the Checklist Design audit for Modal, Button and Toast.

**Docs:**

- New page `apps/docs/content/docs/webhooks.mdx` covering signing secrets, secret rotation, disabled endpoints, throttling and payload retention, plus a `meta.json` entry.
- Update `manual-setup.mdx` (the instance secret now also seals endpoint secrets; changing it requires rotating every endpoint) and the create-route OpenAPI description.
- Add a CLI `doctor` check: endpoint secrets open with the current instance secret.

###### 5. Owner questions

1. **Legacy endpoints.** Should they keep the instance secret until someone rotates them? Default: **yes**. Studio flags them and `doctor` warns. The alternative is a forced rotation with a 7-day overlap at upgrade, which breaks receivers that do not update.
2. **Disable rule.** Proposed default: **failing for 120 hours (5 days) and at least 10 failed attempts**. The alternative is 72 hours, which equals the retry horizon.
3. **Notification.** Default: **`webhook_endpoint.disabled` event + error log + Studio badge, no email**. Senly has no merchant email address. The alternative is a `webhooks.alertEmail` option sent through the email adapter.
4. **Revealing secrets.** Default: **allow `GET …/secret` and Studio Reveal**, since route auth is the app's job. The alternative is to display the secret only at create and rotate time.

###### 6. Size and files

About 7 h for secrets plus about 4 h for disable, without Studio and docs.

- **Secrets lane:**
  - `packages/webhooks/src/index.ts` and its tests
  - new `packages/senly/src/webhooks/endpoint-secrets.ts`
  - `api/routes/webhooks/index.ts`
  - `schemas/versions/2026-08-27/api/webHook.schema.ts`
  - secret methods in `db/adapters/internal-adapter.ts` and `types/context/index.ts`
  - `packages/cli/src/commands/doctor.ts`
- **Health lane** (shared with W-B, see W-B §6).

Depends on: W0 schema/errors step (see Lanes).

---

##### W-B. `410 Gone` and `Retry-After` handling

###### 1. What it is

- A `410` response disables the endpoint.
- `429`, `502`, `503` and `504` throttle all deliveries to that endpoint.
- A `Retry-After` header sets how long the throttle lasts.

Merchant apps receive fewer wasted attempts; Studio shows the throttle.

###### 2. Today

- Any non-2xx response becomes `throw new Error("HTTP …")` (`worker.config.ts:593-609`), followed by the fixed schedule `[0, 5m, 30m, 2h, 5h, 10h, 18h×3]` with ±25 % jitter (`queue/constant.ts:60-86`). The custom `backoffStrategy` ignores the error (`worker.config.ts:672`).
- `settleFailedWebhookDeliveryJob` computes `next_retry_at` with a second, independently jittered delay (`:185-193`), so the "next retry" Studio shows differs from BullMQ's real delay by up to ±25 %.
- `postWebhook` returns the `Response`, and its headers are readable (`webhook-request.ts:92`).
- Other deliveries to a throttling endpoint keep firing: concurrency is 10 at 200 per second for the whole queue.

###### 3. Approaches

|        | Approach                                                                                                                                                                                                           | Cost                                                                                        | Main trade-off                                                                               |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| R1     | Per delivery only: the failed delivery's next delay is `max(schedule, Retry-After)`. BullMQ 6.3.16 `BackoffStrategy(attemptsMade, type, err, job)` receives the error.                                             | O(1), no schema                                                                             | Other deliveries to the same endpoint keep hitting a throttling server.                      |
| **R2** | R1 plus a per-endpoint `throttled_until`. Every delivery to the endpoint waits until then through `job.moveToDelayed` + `DelayedError`, without spending an attempt (the same pattern as `delayWhileBreakerOpen`). | O(1); the endpoint row is already read at send (W-A), and one write per throttling response | Needs a job-age cap so waiting cannot outlast the retry horizon.                             |
| R3     | BullMQ groups or `worker.rateLimit()`.                                                                                                                                                                             | O(1)                                                                                        | Groups are BullMQ Pro only. `rateLimit` pauses the whole queue for every endpoint. Rejected. |

**Recommended: R2.** It is the only option that follows the spec's "throttle additional requests" for every delivery to the endpoint, and it adds no dependency.

###### 4. Recommended design

**Schema:** `webhook_endpoints.throttled_until`, added in the W-A migration.

**`webhook-request.ts`:**

- New `parseRetryAfter(header, now): number | null`, which reads delta-seconds or an HTTP-date (RFC 9110 §10.2.3) and caps the value at `maxRetryAfterSeconds` (default 86 400).
- The worker throws `WebhookDeliveryError` with new optional fields `retryAfterMs` and `disableEndpoint: "gone"`, extended in `@senly/errors`.

**Worker:**

- **2xx:** success, as today.
- **410:**
  - The delivery becomes `FAILED` and is not retried.
  - The endpoint is disabled (`disableWebhookEndpoint(id, "gone")`), which emits `webhook_endpoint.disabled`.
- **429/502/503/504:**
  - The attempt counts.
  - The next delay is `max(schedule, Retry-After ?? 0)`.
  - `throttled_until = max(current, now + (Retry-After ?? 60 s))`.
  - These responses do not set `failing_since`, because the endpoint is alive.
- **Retry-After on other 5xx:** honoured for that delivery's delay only.
- **3xx:** stays a failure (redirects are not followed), and Retry-After is ignored.
- **Before claiming a delivery:**
  - If `throttled_until > now` and the job is less than 96 h old, the worker moves the job to `throttled_until`, writes `next_retry_at` on the row and does not spend the attempt.
  - Past 96 h, the worker sends anyway.
- **One retry delay:** the delay is computed once per failure and stored on the error. `backoffStrategy` and `settleFailedWebhookDeliveryJob` both read it, which fixes the jitter mismatch above.

**API:** no new routes. The endpoint response shows `throttled_until`. The delivery `error` reads, for example, "HTTP 429: throttled until 14:05 UTC (Retry-After 300 s)".

**Studio:**

- Endpoint detail: "Throttled until …" field.
- Delivery detail: "Next retry" shows the real time.

**Docs:** "Throttling" and "Disabled endpoints" sections on `webhooks.mdx`. The security standard project decisions are updated.

###### 5. Owner questions

1. **Retry-After cap.** Default: **24 hours**, after which the schedule continues. The alternative is 1 hour, which keeps most of the 72-hour horizon for real retries.
2. **Should a single `410` disable the endpoint?** The spec says yes. A misconfigured proxy that returns 410 would also disable it. Default: **disable on the first 410**.

###### 6. Size and files

About 4 h. This goes in the **health lane** together with W-A's disable and send-path work, about 12 h combined.

Files:

- `queue/workers/worker.config.ts` (webhook worker only)
- `queue/workers/webhook-request.ts`
- `queue/workers/webhook-delivery-log.ts`
- `queue/constant.ts`
- `queue/queues/jobs.ts`
- `api/utils/dispatch-webhooks.ts`
- `types/queues.interface.ts`
- `api/routes/webhook-deliveries/index.ts` (replay refusal)
- the PUT `is_active` branch in `api/routes/webhooks/index.ts`, coordinated with the secrets lane
- health methods in `internal-adapter.ts`
- `packages/errors/src/index.ts` (`WebhookDeliveryError` fields)

Depends on W0.

---

##### W-C. PII retention for webhook payloads and delivery logs

###### 1. What it is

After a set number of days, Senly removes customer data from stored webhook payloads, receiver responses and event data. Later, it deletes old delivery rows. Merchant apps and Studio see that the data was removed. Customers' phone numbers and names are no longer kept indefinitely (Kenya DPA s. 25(g), s. 39; `logging.md:64`).

###### 2. Today

- **Copies of each payload:** every event's snapshot is copied into `webhook_deliveries.payload`, once per subscribed endpoint (`internal-adapter.ts:11052-11076`). The same snapshot also stays in `events.data`, in BullMQ job data, and in failed jobs, which are kept for 7 days.
- **PII in snapshots:** customer `phone_number`, invoice `customer_phone`, and payment intent and refund `provider_metadata`, which holds raw Daraja callbacks with MSISDN and names (`daraja-c2b.ts:449`, `:543`; LEDGER-13).
- **No purge:** nothing purges these copies. `events` is `undeletable()`, enforced by a database trigger.
- **Safe to redact events:** `findEventByIdempotencyKey` callers only check that an event exists (`daraja-c2b.ts:213,506,567`), so redacting `events.data` breaks no business logic.
- **Existing purge pattern:** the `idempotency-record-purge` job, which runs every 15 minutes on the payment queue in 500-row batches with at most 20 batches per run (`queue/scheduler.ts:191`, `worker.config.ts:770`).

###### 3. Approaches

|        | Approach                                                                                                                                                                                                                      | Cost                                                                                                                                                                              | Main trade-off                                                                                                          |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **P1** | Redact in place after D days: delivery `payload` becomes the thin envelope, `response_body` becomes null, `events.data` becomes `{}`, each with a `*_redacted_at` stamp. Delete terminal delivery rows after a longer window. | O(batch · log n) per run through new indexes `(payload_redacted_at, created_at)` and `(data_redacted_at, created_at)`. The delete uses the existing `(status, created_at)` index. | Two windows to explain. Event history stays, without data.                                                              |
| P2     | Store the payload only in `events.data` and render it at send time. Retention then redacts only events.                                                                                                                       | Saves N−1 copies per event                                                                                                                                                        | Large refactor. The delivery API's `payload` becomes computed, and changing an endpoint's shape alters past deliveries. |
| P3     | Delete everything after D days (Polar).                                                                                                                                                                                       | Simplest                                                                                                                                                                          | Requires dropping the `events` `undeletable()` guard and the restrict foreign key. Loses event history in Studio.       |

**Recommended: P1.** It keeps the event guard, uses the existing purge pattern, and needs no new dependency.

###### 4. Recommended design

**Shared with the M-PESA callback log:** this design and DesignDunningMpesa agreed on one option and one job.

- Option: `createSenly({ retention: { webhookPayloadDays: 30, webhookDeliveryDays: 90, callbackLogDays } })`.
- Job: one hourly scheduler `retention-purge` on the payment queue, job type `retention_purge`. Each table is one step with 500-row batches and at most 20 batches.

**Schema:**

- `webhook_deliveries`:
  - new `payload_redacted_at timestamptz null`
  - new index `webhook_deliveries_redaction_idx (payload_redacted_at, created_at)`
- `events`:
  - new `data_redacted_at timestamptz null`
  - new index `events_redaction_idx (data_redacted_at, created_at)`
- Additive migration only; existing rows are redacted on the first runs.

**Job steps:**

1. **Redact deliveries.** For deliveries with status `SUCCEEDED` or `FAILED`, `created_at < now − webhookPayloadDays` and `payload_redacted_at IS NULL`:
   - `payload` becomes the thin envelope `{ id, object, type, object_type, object_id, api_version, request_id, created_at }`;
   - `response_body` becomes null;
   - `payload_redacted_at` becomes now.
2. **Redact events.** For events with `created_at < cutoff` and `data_redacted_at IS NULL`, `data` becomes `{}` and `data_redacted_at` becomes now. This is an UPDATE; the guard blocks only DELETE.
3. **Delete deliveries.** Delete terminal deliveries with `created_at < now − webhookDeliveryDays`.

Purged counts appear in the job's return value and in an info log.

**Redis:** W-A's slim job data takes payloads out of Redis.

**API:**

- Delivery response adds `payload_redacted_at`.
- Event response adds `redacted_at`.
- Replay of a redacted delivery returns 409 `WEBHOOK_DELIVERY_PAYLOAD_REDACTED`.
  - Action: "Read the current object with GET on context.object_type and context.object_id; payloads older than retention.webhookPayloadDays are removed."
  - Agent retry: `never`.

**Studio:**

- Delivery detail: the payload card reads "Payload removed on <date>", and Retry is disabled with that reason.
- Event detail: shows the same notice.
- Delivery list: unchanged.

**Docs:** "Payload retention" section on `webhooks.mdx`, including the `retention` option table; a new entry in `logging-and-errors.mdx`.

###### 5. Owner questions

1. **Windows.** Default: **payload, response body and event data removed after 30 days; delivery rows deleted after 90 days**. The alternative is 90 days and 1 year for teams that reconcile late.
2. **Event data.** Should `events.data` be redacted on the same 30-day window? Default: **yes**; otherwise the PII stays in the events table, which `GET /events` returns. The alternative is to leave events untouched and retain only deliveries.
3. **Raw Daraja callbacks in `provider_metadata`** (sent in every snapshot and API response). Default: **out of this group**. Strip them in the M-PESA callback-log feature, which stores bodies redacted and can link to them. The alternative is to strip them here, which is a breaking response change.
4. **`audit_logs.changes`.** These hold full snapshots with phone numbers. `logging.md:55` forbids the app from editing or deleting them. Default: **not touched**; recorded as a separate decision.

###### 6. Size and files

About 6 h, plus Studio and docs in their lanes.

Files:

- new `packages/senly/src/retention/webhook-retention.ts`
- purge and redaction methods in `internal-adapter.ts` and `types/context/index.ts`
- the `retention_purge` case in the payment worker and the scheduler entry, shared with the M-PESA callback log (whichever lands first creates it)
- `types/init.ts` (`retention`)
- `api/routes/events/index.ts`
- `schemas/versions/2026-08-27/api/event.schema.ts`
- `webHook-delivery.schema.ts`
- the replay check in `api/routes/webhook-deliveries/index.ts`, after the health lane

Depends on W0 and the M-PESA callback-log design for the shared `retention` option.

---

##### Lanes (no file overlap inside a wave)

| Lane                   | Contents                                                                                                                                                                                                                                                                                                                                                                                                      | Hours | Wave |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ---- |
| **W0 schema + errors** | All columns, enums and indexes above in `tables/{webhook-endpoints,webhook-deliveries,events}.ts`, `generated/drizzle/pg/tables/*`, `tests/support/schema.pg.sql`, `schemas/schema-version-lock.json`; all new codes in `packages/errors` (`base-error-codes.ts`, `api-error-agent.ts`, `index.ts`); `EventsEnum.WEBHOOK_ENDPOINT_DISABLED` in `packages/shared`, its data type and the idempotency-key list. | 2     | 1    |
| **W1 secrets**         | W-A secrets (see W-A §6).                                                                                                                                                                                                                                                                                                                                                                                     | 7     | 2    |
| **W2 endpoint health** | W-A disable and send path, plus W-B (see W-B §6).                                                                                                                                                                                                                                                                                                                                                             | 12    | 2    |
| **W3 retention**       | W-C (see W-C §6).                                                                                                                                                                                                                                                                                                                                                                                             | 6     | 2    |
| **W4 Studio**          | `studio/src/lanes/domain/{contract,read,write,errors}.ts`, `studio/ui/src/lib/queries`, `routes/webhooks/{list,detail}.tsx`, `routes/webhook-deliveries/detail.tsx`, `routes/events/detail.tsx`.                                                                                                                                                                                                              | 5     | 3    |
| **W5 docs**            | `webhooks.mdx`, `meta.json`, `manual-setup.mdx`, `logging-and-errors.mdx`, `docs/standards/security.md` and `jobs.md` project decisions.                                                                                                                                                                                                                                                                      | 2.5   | 3    |

- **Total:** about 34.5 agent-hours.
- **Shared files in wave 2:**
  - W1, W2 and W3 each add separate method blocks to `internal-adapter.ts` and `types/context/index.ts`. One integration owner rebases them.
  - W1 and W2 both touch `api/routes/webhooks/index.ts`: W1 adds new routes, W2 changes the PUT `is_active` branch.
  - W2 and W3 both touch `api/routes/webhook-deliveries/index.ts`: W2 adds the replay disabled check, then W3 adds the redacted check.
- **Contract fixed before wave 2:**
  - `signingSecrets(endpoint, instanceSecret, now): string[]` from W1, called by W2 at the signing site.
  - `disableWebhookEndpoint(id, reason)` from W2.

##### Not in this group

- Per-endpoint FIFO ordering (LEDGER-12 bullet 4).
- Raising the 10-second request timeout to the spec's 15–30 seconds.
- Rotating the instance secret itself. Plugin-sealed tokens share this limit.
- Unbounded `findPendingWebhookDeliveries` in the 60-second reconcile.

### A.dunning-mpesa

#### Designs: dunning and M-PESA

Read from origin/dev `26665680` (#297). Line numbers refer to that commit. No Ratiba anywhere.

---

##### Feature 1: Dunning email cadence and smart retry timing

###### 1. What it is

Subscription dunning picks each STK retry time from the failure's result code, the customer's local hour and payday, and sends the customer an email sequence around those retries. Users: the merchant app (config, webhooks), Studio (collection timeline), the end customer (prompts and emails).

###### 2. Today

- Schedule: `queue/queues/jobs.ts:396-415` — `DUNNING_MAX_ATTEMPTS = 4`, delays `[1, 3, 5, 7]` days, BullMQ `delay` from the moment the job runs. Retries land at whatever clock time the first failure happened (03:00 EAT is possible).
- Chain: `retrySubscriptionPayment` (`worker.ts:4393-4543`) writes `next_payment_attempt` _before_ charging, queues `inv-ac-<inv>-dun-<n>`, and pre-schedules attempt n+1 at a fixed delay. The 15-minute `dunning-retry-check` sweeper (`enqueueDueSubscriptionDunning`, `worker.ts:4545`; `scheduler.ts:206`) re-enqueues by `next_payment_attempt`.
- Counting: `attempt_count` rises only inside `confirmPaymentIntent` when a prompt is really being sent (`worker.ts:3400-3414`); a PROCESSING intent returns without counting (`:3365`).
- Failure: the only caller of `recordInvoicePaymentFailure` is the failed-callback path (`worker.ts:1766`) with the canonical code from `createPaymentError` (`insufficient_funds`, `transaction_cancelled`, `customer_unreachable`, `invalid_pin`, …). The code is used only for the email; every code gets the same schedule. Push-initiation failures never reach it; the pre-scheduled job carries on.
- Terminal: attempt > max → UNPAID + invoice UNCOLLECTIBLE + benefits revoked (`worker.ts:4413-4518`).
- Email: `runInvoicePaymentFailureEffects` (`subscriptions/dunning.ts`) sends `invoice.payment_failed` on every failure. Copy (`worker.config.ts:1326-1343`) says "Please update your payment method", with no pay link and no next prompt time. No email before a retry, none at UNPAID.
- SEND_INVOICE reminders: `payments/dunning-cadence.ts` fixed stages −3/0/+3 days, uncollectible at +7; the sweep sends at whatever hour it runs.
- Test clocks: `findTestClockDueEvents` (`internal-adapter.ts:~12500`) drives `dunning` and `invoice_reminder` from `next_payment_attempt`/due date; `scheduleNextDunningAttempt` is a no-op on clocks.
- Not merged yet: FixDunningEnd (`24ef96ee`, `f31e3085`) — auto_advance-off invoices spend attempts by time and end at UNPAID; no-phone → `NO_PAYMENT_METHOD`. This design builds on it.

###### 3. Approaches

|     | Approach                                                                                                                                                             | Cost                                  | Main trade-off                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------ |
| A   | Keep the day offsets; snap every retry into a local-hours window (08:00–20:00) with a per-invoice spread                                                             | O(1) per attempt, no schema           | Fixes 03:00 prompts only; a 1037 or an empty wallet still waits days     |
| B   | **Rule table**: classify the code (funds / unreachable / declined / provider / stop), pick a time per class, snap into the window, never past the episode's end date | O(1) per attempt; one nullable column | Payday dates are a guess the owner sets; table needs tests per class     |
| C   | Learned: per customer, retry at the hour of their past successful payments (`payment_intents` SUCCEEDED, indexed by customer)                                        | O(k) per attempt, k ≤ 20 rows         | Cold start for new customers; opaque behaviour; hard to test with clocks |

**Recommend B** (includes A). Deterministic, testable on test clocks, and covers every M-PESA case the audit (SUB-17, MP9) names. C can sit on top later as a tie-break.

###### 4. Design

**Policy** (new pure module `subscriptions/retry-policy.ts`):

| Class       | Canonical codes                                                                                                                                                             | Next retry                                                                                                   | Counts an attempt                                              |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| funds       | `insufficient_funds` (1), `daily_limit_exceeded` (4)                                                                                                                        | day offset; if outside the payday window and the window opens before the episode end, the window's first day | yes                                                            |
| unreachable | `customer_unreachable` (1037), `transaction_expired` (1019)                                                                                                                 | +6 h                                                                                                         | yes                                                            |
| declined    | `transaction_cancelled` (1032), `invalid_pin` (2001), `unknown_error`, anything unmapped                                                                                    | day offset                                                                                                   | yes                                                            |
| provider    | `transaction_in_progress` (1001), `provider_unavailable`, `provider_timeout`, `rate_limit_exceeded`, `internal_server_error`, `invalid_credentials`, `invalid_access_token` | +1 h                                                                                                         | no (attempt refunded with a guarded `attempt_count = n → n-1`) |
| stop        | `invalid_phone_number`, `NO_PAYMENT_METHOD`, `PAYMENT_AMOUNT_EXCEEDS_LIMIT`                                                                                                 | no more prompts; remaining attempts spent by time (FixDunningEnd rule), emails continue                      | n/a                                                            |

Every time then goes through `snapToWindow`: the next instant inside `retryHours` (default 08:00–20:00) in the subscription's zone, plus `hash(invoice_id) mod spreadMinutes` (default 60) so 08:00 does not fire every prompt at Daraja at once. Hard bound: no retry is ever later than `first_failure + sum(retryDelaysDays)` (16 days by default), so smart timing never lengthens the recovery window. Merchant or provider faults never push a customer to UNPAID.

**Scheduling flow.** `recordInvoicePaymentFailure` writes `next_payment_attempt` from the policy in its transaction; `runInvoicePaymentFailureEffects` enqueues the dunning job with `delay = next − now` for every failure (today: only the first). `retrySubscriptionPayment` keeps writing a fallback `next_payment_attempt` before charging (covers push-initiation failures and stuck intents) but no longer pre-schedules n+1; the 15-minute sweeper stays the backstop. Job ids unchanged (`sub-dun-<sub>-<inv>-<n>`).

**Emails** (`worker.config.ts`, new `EmailJobData` types, copy in third person, M-PESA wording, every email carries the invoice pay link):

1. `invoice.payment_failed` — rewritten per class: amount, attempt n of max, next prompt date and time in the customer's zone.
2. `invoice.payment_retry_upcoming` — new, `reminderLeadHours` (default 24) before each retry; skipped when the retry is closer than the lead (unreachable/provider classes). The one before the last attempt uses final-notice copy.
3. `subscription.unpaid` — new, at the terminal step, with the pay link.
   Each can be switched off. SEND_INVOICE reminders (`dunning-cadence.ts`) get configurable offsets and the same window snap.

**Config** (code, next to DesignTime's `billing.timeZone`):

```ts
createSenly({ billing: { timeZone, dunning: {
  retryDelaysDays?: number[]            // default [1, 3, 5, 7]; length = max attempts (1–8)
  retryHours?: { start: number; end: number } // default { start: 8, end: 20 }
  spreadMinutes?: number                // default 60
  paydayWindow?: { fromDay: number; toDay: number } | false // default see Q2
  emails?: { paymentFailed?: boolean; retryUpcoming?: boolean | { leadHours: number }; unpaid?: boolean }
  invoiceReminders?: { offsetsDays: number[]; uncollectibleAfterDays: number } // default [-3,0,3], 7
} } })
```

Invalid config fails at boot with a new `INVALID_DUNNING_CONFIG` (500, `@senly/errors`; action names the bad field and its allowed range; agent `{ retry: "none", needs_customer: false }`).

**Schema.** `invoices.dunning_reminded_attempt` int null — guarded `UPDATE … WHERE dunning_reminded_attempt IS DISTINCT FROM n` before the reminder email, so the sweeper and clocks never send it twice. Additive nullable column, new schema-registry version layer (`changed: ["invoices"]`). No backfill.

**API / events.** No new routes. `invoice.next_payment_attempt` and `attempt_count` already exist. New durable event `invoice.payment_retry_upcoming` (fires with reminder 2, whether or not email is on), so merchants can send their own SMS (Q4).

**Jobs.** New test-clock due event `dunning_reminder` (`internal-adapter.ts` due-event scan, `test-clocks/events.ts`, `advance.ts`); reminder job id `email-dun-rem-<inv>-<n>`. No new scheduler.

**Studio.** Invoice detail: "Collection" card with attempt n of max, last failure code, next prompt time in the customer's zone, planned retries. Subscription detail: PAST_DUE strip with the next prompt time. Jobs templates (`ui/src/routes/jobs/templates.ts`) and the test-clock advance list get the new event. Audit against the Web app checklists at build time.

**Docs.** New `apps/docs/content/docs/dunning.mdx` (schedule, classes, window, emails, config, end state), `meta.json`, error page for `INVALID_DUNNING_CONFIG`, event reference for `invoice.payment_retry_upcoming`. Update `docs/standards/payments-mpesa.md` (repo facts).

###### 5. Owner questions

1. **Prompt hours.** Default: 08:00–20:00 in the subscription's zone (Africa/Nairobi when unset), spread over the first 60 minutes.
2. **Payday shift for insufficient funds.** Default: on, window 25th → 5th, never past the 16-day end. [INFERENCE: Kenyan salaries cluster at month end; no source checked.]
3. **Stop-class codes.** Default: stop prompts, keep emails with the pay link, end at UNPAID when the schedule runs out (FixDunningEnd rule). Alternative: end at UNPAID at once.
4. **New event `invoice.payment_retry_upcoming`.** Default: yes (phone-only customers get no email; merchants send the SMS).
5. **Where the policy lives.** Default: `createSenly` code config. Alternative: DB settings editable in Studio (adds a table and routes, about +6 h).
6. **End state.** Default: UNPAID only (today). Alternative: add `endState: "cancel"`.

###### 6. Size and lanes (≈ 14 agent-hours)

- D1 policy + chain, 5 h: new `subscriptions/retry-policy.ts` + test; `subscriptions/dunning.ts`, `queue/queues/jobs.ts`, `queue/workers/worker.ts` (`retrySubscriptionPayment`, `enqueueDueSubscriptionDunning`, `runInvoiceDunningAction`), `payments/dunning-cadence.ts`, `types/init.ts`, `context/create-payment-context.ts`, `packages/errors/src/{base-error-codes,index}.ts`.
- D2 emails, 2 h: `queue/workers/worker.config.ts`, `types/queues.interface.ts`, `@senly/shared` events enum.
- D3 schema + clocks, 3 h: `db/get-tables.ts`, schema-registry layer, `generated/drizzle/pg`, `db/adapters/internal-adapter.ts`, `types/context/index.ts`, `test-clocks/{events,advance}.ts`.
- D4 Studio, 3 h: `packages/studio/src/lanes/domain/{contract,read,index}.ts`, `ui/src/routes/{invoices,subscriptions,test-clocks}/…`, `ui/src/routes/jobs/templates.ts`.
- D5 docs, 1 h.
- Depends on: FixDunningEnd merged; DesignTime's `subscriptions/zoned-time.ts` and `billing.timeZone` (time.md). Shares `worker.ts`, `internal-adapter.ts`, `get-tables.ts`, `types/queues.interface.ts` with Feature 2: run D1/D3 and C2/C1 one after the other, or give one agent each shared file.

---

##### Feature 2: Inbound callback log

###### 1. What it is

Senly stores every request Daraja sends it (STK, Transaction Status and Reversal results and timeouts, C2B validation and confirmation) and every Pull row it acts on, with redacted body, safe headers and outcome, and Studio lists them. Users: merchant support and engineers (Studio, API), agents (API).

###### 2. Today

- Routes: `POST /payment_intents/callback` (`api/routes/payment-intents/index.ts:1865-2068`) takes STK, Transaction Status, Reversal and timeout bodies; `processDarajaCallback` (`providers/daraja/process.ts:825`) picks the decoder from the envelope key. C2B: `/providers/daraja/c2b/validation` and `/confirmation` (`api/routes/providers/daraja-c2b.ts:841, 1008`). Pull rows come from the sweeper (`payments/pull-sweeper.ts`), not from HTTP.
- What survives: runtime wide events `daraja.callback.received/processed/failed` (streamed, not stored); `provider_event_records` (`get-tables.ts:3906`) written only inside the settle transaction, `undeletable()`, unique on `(provider, account, event_id)`, full unredacted `raw_payload`.
- Lost (audit PAY-12): unmatched STK callbacks (`process.ts:299-336`), refused success callbacks (amount/phone), callbacks Daraja never confirms (dropped after 4 re-queries), IP/token rejections (counted in Redis by `callback-failure-limit.ts`, nothing stored).
- STK outcome is two-phase: the route queues `payment:callback` with `verify_with_provider: true` (`process.ts:345-360`); the worker's STK Query (`worker.ts:990-1091`) decides later.
- Standards conflict: `docs/standards/security.md:83` (OWASP Webhook Security cheat sheet) says callback logs never record full bodies or tokens; PAY-12 (Polar `ExternalEvent`, Lago inbound webhooks) says store the raw body before processing.

###### 3. Approaches

|     | Approach                                                                                                                               | Cost                                                                        | Main trade-off                                                                                                                        |
| --- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| A   | Widen `provider_event_records`: insert on arrival, add route/IP/outcome                                                                | 1 insert/callback                                                           | Table is `undeletable()` (no retention), unique on event id (rejected or duplicate callbacks have no slot), mixes dedupe with logging |
| B   | **New table `provider_callbacks`**: insert on arrival (redacted), update the outcome at the end of the route and again from the worker | 1 insert + 1–2 updates per callback; purge O(batch) on a `created_at` index | One more table and write path; about 1–2 KB per row                                                                                   |
| C   | Structured log lines only, to the app's log drain                                                                                      | no DB cost                                                                  | Bodies forbidden in logs (security.md:83); Studio has nothing to read; lost on restart                                                |

**Recommend B.** It answers PAY-12, keeps dedupe and logging apart, and allows retention.

###### 4. Design

**Table `provider_callbacks`** (id prefix `pcb`):
`id`, `provider` (`DARAJA`), `route` (path without query, or `pull`), `kind` (`stk`, `transaction_status`, `transaction_status_timeout`, `reversal`, `c2b_validation`, `c2b_confirmation`, `pull`, `unknown`), `source_ip`, `headers` json (allowlist: `content-type`, `content-length`, `user-agent`), `token_present` bool, `body` json null (redacted), `body_bytes` int, `body_sha256`, `body_truncated` bool (cap 64 KiB), `http_status` int, `response_body` json (the ack sent back, e.g. C2B accept/reject), `outcome` (`received`, `processed`, `duplicate`, `unmatched`, `refused`, `dropped`, `failed`), `outcome_code` (e.g. `DARAJA_CALLBACK_SOURCE_IP_FORBIDDEN`, `amount_mismatch`, `short_code_mismatch`, `provider_disagrees`, `verification_exhausted`), `result_code` varchar(20), `provider_reference` (CheckoutRequestID / TransID / OriginatorConversationID), `receipt_number`, `amount` int null (minor units, under the KES 250,000 cap), `payment_intent_id`, `refund_id`, `payment_receipt_id`, `provider_event_record_id` (all nullable, set null on delete), `duration_ms`, `created_at` (received), `processed_at`, `updated_at`.
Indexes: `created_at`, `(outcome, created_at)`, `provider_reference`, `payment_intent_id`. Deletable (not `undeletable()`). New schema-registry layer (`added: ["provider_callbacks"]`). No backfill.

**Redaction at write**, reusing `@senly/logger` `redactLogValue` plus the `REDACTED_EVENT_KEYS` key list: `PhoneNumber`, `MSISDN`/`msisdn`, `FirstName`/`MiddleName`/`LastName` and the name-bearing Result parameters (`DebitPartyName`, `CreditPartyName`, `ReceiverPartyPublicName`, …) become last-3-digit phone masks or `"[redacted]"`. The `?t=` callback token is never stored, only `token_present`. Payment rows keep the full phone where settlement needs it; the log never does.

**Capture.** New `providers/daraja/callback-log.ts`: `openCallbackLog(ctx)` inserts the row before any check or decision, `closeCallbackLog(id, outcome)` updates it in `finally`. Requests refused by IP or token are stored without a body; requests answered 429 by the failure lockout are not stored (bounds writes from a hostile source). A failed log write logs a warning and never blocks the callback. Queued work (`payment:callback`, C2B Transaction Status and Pull checks, refund results) carries `provider_callback_id` (an id only, no PII) so the worker records the final outcome: settled → `processed`, Daraja disagrees → `refused/provider_disagrees`, re-queries exhausted → `dropped/verification_exhausted`. The Pull sweeper writes one row per pulled row it recovers or leaves unmatched.

**API** (read-only; route auth stays with the app):

- `GET /provider_callbacks` — `limit`, `starting_after`, `ending_before`, filters `outcome`, `kind`, `payment_intent` (`pi_…`), `created[gte|lt]`; `{ object: "list", data, has_more, url }`, newest first.
- `GET /provider_callbacks/:id` — `{ object: "provider_callback", id: "pcb_…", … }` with prefixed related ids.
- New error `PROVIDER_CALLBACK_NOT_FOUND` (404; action: list callbacks to find the id; agent `{ retry: "none", needs_customer: false }`).
- No webhook events: callbacks are provider traffic, not billing objects. No replay route (the stored body is redacted; recovery stays with the existing Transaction Status and Pull paths).

**Retention.** `createSenly({ retention: { callbackLogDays } })`, default 90, shared with DesignWebhooks (`webhookPayloadDays`, `webhookDeliveryDays`). One hourly scheduler `retention-purge`, job type `retention_purge` on the payment queue, 500-row batches, at most 20 per run (the `idempotency-record-purge` pattern). This design adds the step "delete `provider_callbacks` older than `callbackLogDays`".

**Studio.** New "M-PESA callbacks" item in the API nav group after Receipts: list (time, kind, outcome badge, result code, amount, reference, linked payment) with outcome/kind filters; detail with summary fields, redacted body (`JsonCard`), headers, response sent, and links to the payment intent / receipt / refund. Payment intent detail gets a "Callbacks" related card. Files: `packages/studio/src/lanes/domain/{contract,read,index}.ts`, `ui/src/routes/callbacks/{list,detail}.tsx`, `ui/src/shell/nav.ts`, `ui/src/router*.ts`, `ui/src/routes/payment-intents/detail.tsx`. Audit against the Web app list/detail and Table checklists at build time.

**Docs.** New `apps/docs/content/docs/mpesa-callbacks.mdx` (what is stored, redaction, outcomes, retention, API), API reference via openapi metadata, error page. Record the redacted-body decision in `docs/standards/security.md` and the facts in `payments-mpesa.md`.

###### 5. Owner questions

1. **Body storage** (the standards conflict above). Default: redacted body in the database, never in log lines. Alternatives: metadata only (no body), or full body for N days then redacted.
2. **Retention.** Default: 90 days, configurable, minimum 1. Alternative: keep forever unless set.
3. **Refused-source callbacks.** Default: store metadata without body; skip rows for rate-limited (429) requests.
4. **Public API.** Default: list + retrieve routes. Alternative: Studio only (saves about 3 h).

###### 6. Size and lanes (≈ 17 agent-hours)

- C1 schema, 3 h: `db/get-tables.ts`, schema-registry layer, `generated/drizzle/pg`, `db/utils/index.ts` (`pcb`), `db/adapters/internal-adapter.ts`, `types/context/index.ts`, `hooks/model-map.ts`.
- C2 capture, 5 h: new `providers/daraja/callback-log.ts` + test; `api/routes/payment-intents/index.ts` (`receiveDarajaCallback`), `api/routes/providers/daraja-c2b.ts`, `providers/daraja/process.ts`, `queue/workers/worker.ts`, `payments/pull-sweeper.ts`, `types/queues.interface.ts`.
- C3 API, 3 h: new `api/routes/provider-callbacks/index.ts`, `api/routes/index.ts`, `schemas`, `packages/errors/src/{base-error-codes,index}.ts`.
- C4 retention, 1 h: `queue/scheduler.ts`, `queue/workers/worker.config.ts` — one owner for the shared `retention_purge` job (whichever of this and DesignWebhooks lands first creates it).
- C5 Studio, 4 h. C6 docs, 1 h.
- Depends on: nothing unmerged. Shares files with Feature 1 (see above) and with the webhook retention work (C4 files).

## Appendix B. Held test patches

### laneP-c2b-status-verification.patch

```diff
diff --git a/packages/senly/tests/payments/c2b-status-verification.integration.test.ts b/packages/senly/tests/payments/c2b-status-verification.integration.test.ts
index ed4fe928..e52184f2 100644
--- a/packages/senly/tests/payments/c2b-status-verification.integration.test.ts
+++ b/packages/senly/tests/payments/c2b-status-verification.integration.test.ts
@@ -217,6 +217,7 @@ describe.skipIf(skip !== null)(
 			query: (transactionId: string) => Promise<string>,
 			observed?: {
 				delays: number[];
+				attempts?: number[];
 				logger: VerifyC2BWithTransactionStatusDeps["logger"];
 			},
 		) =>
@@ -243,6 +244,7 @@ describe.skipIf(skip !== null)(
 					),
 				reschedule: (data, delay) => {
 					observed?.delays.push(delay);
+					observed?.attempts?.push(data.attempt);
 					return enqueueC2BTransactionStatusVerification(queues, data, {
 						delay,
 					});
@@ -487,5 +489,201 @@ describe.skipIf(skip !== null)(
 				settledCheck: "settled",
 			});
 		});
+
+		test.each([
+			{ case: "names no invoice", billRef: "INV-NOSUCH", shillings: "50" },
+			{ case: "pays another amount", billRef: "", shillings: "70" },
+		])(
+			"a late Completed Result that $case settles the stored unverified receipt at Daraja's amount",
+			async ({ billRef, shillings }) => {
+				const invoice = await seedOpenInvoice(5_000);
+				const transId = billRef ? "QKLATEUN08" : "QKLATEAM09";
+				await confirmPaybill(transId, billRef || invoice.number, 40);
+				const job = await queuedVerification(transId);
+				const originators: string[] = [];
+				const query = async () => {
+					originators.push(`oc_late_${transId}_${originators.length}`);
+					return originators.at(-1)!;
+				};
+				for (let attempt = 0; attempt <= 4; attempt++) {
+					await verify({ ...job, attempt }, query);
+				}
+
+				await deliverResult(
+					statusResult(originators.at(-1)!, transId, { shillings }),
+				);
+
+				expect({
+					invoice: (await settled(invoice.id)).status,
+					receipts: await unverifiedReceipts(),
+					next: await verify({ ...job, attempt: 5 }, query),
+				}).toEqual({
+					invoice: "OPEN",
+					receipts: [
+						{
+							provider_transaction_id: transId,
+							amount: Number(shillings) * 100,
+							matched_invoice_id: null,
+							verification: null,
+						},
+					],
+					next: "settled",
+				});
+			},
+		);
+
+		test("a late Completed Result that pays the invoice records the stored unverified receipt at Daraja's amount", async () => {
+			const invoice = await seedOpenInvoice(5_000);
+			await confirmPaybill("QKLATEPD10", invoice.number, 40);
+			const job = await queuedVerification("QKLATEPD10");
+			const originators: string[] = [];
+			const query = async () => {
+				originators.push(`oc_latepd_${originators.length}`);
+				return originators.at(-1)!;
+			};
+			for (let attempt = 0; attempt <= 4; attempt++) {
+				await verify({ ...job, attempt }, query);
+			}
+
+			await deliverResult(
+				statusResult(originators.at(-1)!, "QKLATEPD10", { shillings: "50" }),
+			);
+
+			expect({
+				invoice: (await settled(invoice.id)).status,
+				receipts: await unverifiedReceipts(),
+				next: await verify({ ...job, attempt: 5 }, query),
+			}).toEqual({
+				invoice: "PAID",
+				receipts: [
+					{
+						provider_transaction_id: "QKLATEPD10",
+						amount: 5_000,
+						matched_invoice_id: invoice.id,
+						verification: null,
+					},
+				],
+				next: "settled",
+			});
+		});
+
+		const contradictedReceipt = (transId: string) => ({
+			provider_transaction_id: transId,
+			amount: 5_000,
+			matched_invoice_id: null,
+			verification: {
+				status: "unverified",
+				code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
+				reason: "contradicted_by_transaction_status",
+			},
+		});
+
+		test.each([
+			{ case: "ResultCode 2032", transId: "QKCONTRA11", resultCode: 2032 },
+			{ case: "status Declined", transId: "QKCONTRA12", status: "Declined" },
+			{ case: "another receipt", transId: "QKCONTRA13", receipt: "QKOTHER013" },
+		])(
+			"a Result with $case stops the queries and stores the receipt at 22.5 minutes as contradicted",
+			async ({ transId, resultCode, status, receipt }) => {
+				const invoice = await seedOpenInvoice(5_000);
+				await confirmPaybill(transId, invoice.number, 50);
+				const job = await queuedVerification(transId);
+				const observed = {
+					delays: [] as number[],
+					attempts: [] as number[],
+					logger: { warn: vi.fn(), error: vi.fn() },
+				};
+				const originators: string[] = [];
+				const query = async () => {
+					originators.push(`oc_contra_${transId}_${originators.length}`);
+					return originators.at(-1)!;
+				};
+
+				const outcomes = [await verify(job, query, observed)];
+				await deliverResult(
+					statusResult(originators[0]!, receipt ?? transId, {
+						resultCode,
+						status,
+					}),
+				);
+				for (const attempt of [1, 4]) {
+					outcomes.push(await verify({ ...job, attempt }, query, observed));
+				}
+
+				expect({
+					outcomes,
+					delays: observed.delays,
+					attempts: observed.attempts,
+					queries: originators.length,
+					invoice: (await settled(invoice.id)).status,
+					receipts: await unverifiedReceipts(),
+					errors: observed.logger.error.mock.calls.length,
+				}).toEqual({
+					outcomes: ["rescheduled", "rescheduled", "contradicted"],
+					delays: [30_000, 1_320_000],
+					attempts: [1, 4],
+					queries: 1,
+					invoice: "OPEN",
+					receipts: [contradictedReceipt(transId)],
+					errors: 0,
+				});
+			},
+		);
+
+		test("a contradicting Result after the 22.5-minute store relabels the receipt as contradicted and stops the queries", async () => {
+			const invoice = await seedOpenInvoice(5_000);
+			await confirmPaybill("QKCONTRA14", invoice.number, 50);
+			const job = await queuedVerification("QKCONTRA14");
+			const observed = {
+				delays: [] as number[],
+				attempts: [] as number[],
+				logger: { warn: vi.fn(), error: vi.fn() },
+			};
+			const originators: string[] = [];
+			const query = async () => {
+				originators.push(`oc_contra14_${originators.length}`);
+				return originators.at(-1)!;
+			};
+			for (let attempt = 0; attempt <= 4; attempt++) {
+				await verify({ ...job, attempt }, query, observed);
+			}
+
+			await deliverResult(
+				statusResult(originators.at(-1)!, "QKCONTRA14", { status: "Declined" }),
+			);
+
+			expect({
+				outcome: await verify({ ...job, attempt: 5 }, query, observed),
+				attempts: observed.attempts,
+				queries: originators.length,
+				receipts: await unverifiedReceipts(),
+			}).toEqual({
+				outcome: "contradicted",
+				attempts: [1, 2, 3, 4, 5],
+				queries: 5,
+				receipts: [contradictedReceipt("QKCONTRA14")],
+			});
+		});
+
+		test("a Result that reports an initiator error keeps the queries running", async () => {
+			const invoice = await seedOpenInvoice(5_000);
+			await confirmPaybill("QKINITER15", invoice.number, 50);
+			const job = await queuedVerification("QKINITER15");
+			const originators: string[] = [];
+			const query = async () => {
+				originators.push(`oc_initer_${originators.length}`);
+				return originators.at(-1)!;
+			};
+
+			await verify(job, query);
+			await deliverResult(
+				statusResult(originators[0]!, "QKINITER15", { resultCode: 2001 }),
+			);
+
+			expect({
+				next: await verify({ ...job, attempt: 1 }, query),
+				queries: originators.length,
+			}).toEqual({ next: "rescheduled", queries: 2 });
+		});
 	},
 );

```

### S2-uncollectible-auto-charge.patch

```diff
diff --git a/packages/senly/tests/api/routes/invoices/invoice-concurrency.integration.test.ts b/packages/senly/tests/api/routes/invoices/invoice-concurrency.integration.test.ts
index c469b875..11feb3fc 100644
--- a/packages/senly/tests/api/routes/invoices/invoice-concurrency.integration.test.ts
+++ b/packages/senly/tests/api/routes/invoices/invoice-concurrency.integration.test.ts
@@ -342,6 +342,45 @@ describe.skipIf(skip !== null)(
 			},
 		);

+		test("an auto-charge intent opened before its invoice became UNCOLLECTIBLE is not confirmed afterwards, while a manual payment still is", async () => {
+			const { customerId } = await seedCustomer();
+			const invoiceId = await seedDraft(customerId);
+			expect(await post(finalizeInvoice(rateLimiters), invoiceId)).toBe("ok");
+			const intent = await kit.internalAdapter.createPaymentIntent({
+				amount: 30_000,
+				currency: Currency.KES,
+				phone_number: "+254711000111",
+				customer_id: customerId,
+				provider: PaymentProviders.DARAJA,
+				invoice_id: invoiceId,
+			});
+			await kit.pool.query(
+				"update invoices set status = $2, auto_advance = true, marked_uncollectible_at = now() where id = $1",
+				[invoiceId, InvoiceStatus.UNCOLLECTIBLE],
+			);
+			const intentStatus = async () => {
+				const { rows } = await kit.pool.query<{ status: string }>(
+					"select status from payment_intents where id = $1",
+					[stripPrefix(intent.id)],
+				);
+				return rows[0]?.status;
+			};
+
+			const autoCharged = await kit.internalAdapter.confirmPaymentIntent(
+				intent.id,
+				undefined,
+				{ require_auto_advance: true },
+			);
+			expect(autoCharged).toBeNull();
+			expect(await intentStatus()).toBe(
+				PaymentIntentStatus.REQUIRES_CONFIRMATION,
+			);
+
+			const manual = await kit.internalAdapter.confirmPaymentIntent(intent.id);
+			expect(manual).not.toBeNull();
+			expect(await intentStatus()).toBe(PaymentIntentStatus.PROCESSING);
+		});
+
 		test("pay racing void and mark-uncollectible never pushes an STK prompt for a voided invoice", async () => {
 			const { customerId, methodId } = await seedCustomer();
 			const races = [];

```

## Appendix C. Tests for later

###### From fix-wave-1-autocharge-report.md

- A CHARGE_AUTOMATICALLY renewal invoice above KES 250,000: auto-charge job completes; no payment intent; one `invoice.payment_failed` event with `PAYMENT_AMOUNT_EXCEEDS_LIMIT` and a webhook delivery row; invoice `auto_advance = false`, `attempt_count = 4`; subscription PAST_DUE with a `subscription.updated` event; `invoice.payment_failed` email enqueued; dunning job attempt 5 scheduled ~7 days out.
- Running that dunning job makes the subscription UNPAID and the invoice UNCOLLECTIBLE, with no STK push.
- Running the auto-charge job twice (sequentially and concurrently) yields one event and one transition.
- TRIALING subscription refused at trial end goes PAST_DUE via `TRIAL_END_PAYMENT_FAILED`.
- Already PAST_DUE subscription: invoice gets attempt_count 4, no second `subscription.updated`.

###### From fix-wave-1-daraja-token-report.md

1. Token fetch slower than 30 s total (e.g. getToken resolving after 31 s with fake timers): the STK push fails with the request never sent and the abort timer starts only after the token resolves (request still gets its full 30 s).
2. `getToken` rejects with `[TOKEN_FETCH_FAILURE]` through the default `$fetch`: `classifyProviderInitiationFailure` → `definitive_rejection`; no Daraja endpoint hit.
3. Shared store: another process holds the lease and never writes a token → waiter throws `[TOKEN_FETCH_FAILURE]` at 10 s, and a second call right after is not served from the local cooldown (it waits again / picks up a token written meanwhile).
4. Waiter acquires the lease after waiting and the endpoint keeps failing → total token time ≤ 28 s, failure is `[TOKEN_FETCH_FAILURE]`.
5. 401 on the request, fresh token arrives after 28 s from the call start (or the call reaches the 401 after 28 s) → no second request reaches Daraja; the error is the 401/`invalid_access_token` `ApiError`, `definitive_rejection`, before the breaker's 30 s.
6. In a worker with the real breaker: a token stall does not produce `initiation_outcome: "unknown"` / PROMPT_UNCONFIRMED or `reversal_outcome_unknown`.

###### From fix-wave-1-discount-bigint-report.md

- A renewal with an uncapped percentage discount whose amount exceeds 2,147,483,647 minor units on its first application inserts the redemption, and the renewal invoice is created.
- The redemption's `discount_amount` reads back as a JS number equal to the invoice `discount` through both the drizzle and Kysely adapters.
- The `/discount_redemptions` API returns that amount as an integer.

###### From fix-wave-1-discount-bigint-report.md

- POST /discounts with each of the six fields at 2,147,483,648 returns 400 validation error; at 2,147,483,647 it creates the discount.

###### From fix-wave-1-discount-bigint-report.md

- POST /prices, /products (default_price_data), /prices/{id}/tiers with each capped field at 2^31 returns 400; at 2^31-1 succeeds; divide_by 2.5 returns 400.

###### From fix-wave-1-discount-bigint-report.md

- POST /invoice_line_items and PUT /invoice_line_items/{id} with `unit_amount` 2^31 return 400; 2^31-1 succeeds.

###### From fix-wave-1-discount-report.md

- I3: period invoice A=1000 undiscounted; mid-period update attaches 25% FOREVER discount with items B=2000
  (ALWAYS_INVOICE) → 250; at a quarter left change to C=4000 → proration 375; cancel with proration
  instead → credit 375. Same with CREATE_PRORATIONS (pending redemption) → pending adjustment +375.
- I3: voided proration invoice → discount not counted as billed.
- I3: pending redemption from a previous period (left pending because the renewal invoice carried the
  discount) is not counted after renewal; discount removed then re-attached by a discount-only PUT is not
  counted as billed unless the period invoice carried it.
- I3: downgrade credit placed on a DRAFT period invoice links a new redemption that is counted on the next change.
- I3: renewal invoice voided, discount D deleted, stale pending redemption of D → downgrade/cancel credit is
  undiscounted (fallback drops the deleted discount).
- I3: the renewal invoice's own first-application redemption (written right after the invoice) does not change
  the billed side: the result equals the period-invoice branch.
- M3: clock advanced past a discount's `expires_at` → PUT discount_id returns 400 DISCOUNT_EXPIRED; clock
  past `starts_at` (real time before it) → accepted.

###### From fix-wave-1-idem-fail-report.md

- Adapter whose `updateIdempotencyRecordIfCurrent` rejects (e.g. connection error): `settleIdempotencyFailure` resolves to the original error, `logger.error` called once with `details.idempotencyRecordId` and `request.requestId`, record stays `pending` with its lease.
- Same for `deleteIdempotencyRecordIfCurrent` rejecting on a 409 / `after_wait` / `same_request` error.
- Ownership loss still rejects with `IdempotencyOwnershipLostError` (existing tests cover).
- Route level (e.g. subscriptions create via `fail()`, refunds create directly): a settle DB error yields the route's 4xx envelope and the `*_failed` runtime event still emits.

###### From fix-wave-1-idem-fail-report.md

- Unit: `settleIdempotencyFailure` with `updateIdempotencyRecordIfCurrent` rejecting → resolves to the original error, one `logger.error` with `details.idempotencyRecordId` and `request.requestId`, record stays `pending`.
- Unit: same with `deleteIdempotencyRecordIfCurrent` rejecting on a 409 / `after_wait` / `same_request` error.
- Route: a settle DB error on subscriptions create (via `fail()`) and refunds create (direct call) returns the route's 4xx and still emits the `*_failed` event.
- Pre-existing: `invoice-lifecycle-random.integration.test.ts` wave 43 fails on dev a49442fb (handed to another agent by Main).

###### From fix-wave-1-meter-active-report.md

1. POST /subscriptions with a metered price on an inactive meter → 409 `METER_INACTIVE`, `context.meter_id`, no subscription row; same with `allowSharedMeterSubscriptions: true`.
2. POST /subscription_items with such a price, and POST /subscription_items/:id changing to such a price → 409, no item row, no proration. POST /subscription_items/:id on an item already on an inactive meter (quantity change, same price) → succeeds.
3. POST /subscriptions/:id with items: adding a price on an inactive meter → 409; keeping an existing item on an inactive meter while swapping another item or removing it → succeeds.
4. Race: deactivate the meter and create a subscription on it concurrently (Postgres) → exactly one of 200 deactivation or 201 subscription succeeds; never an inactive meter with a newly placed live item.
5. Guidance test: `METER_INACTIVE` has an action and complete agent block (covered by the existing loop in `agent-guidance.test.ts`).

###### From fix-wave-1-pay-queues-report.md

- Each of invoice pay, pay link, checkout pay with `internalQueues` undefined: response 503 SERVICE_UNAVAILABLE, no payment intent created, invoice/session `payment_intent_id` unchanged, no STK prompt allowance consumed (pay link, checkout), and a later request with queues configured succeeds (invoice pay: with a new idempotency key — the same key gets the recorded failure, 409 IDEMPOTENCY_REQUEST_FAILED, like any failed invoice pay; before the fix a new key got 400 PAYMENT_INTENT_ALREADY_PROCESSING).
- Invoice pay with an already-SUCCEEDED intent and no queues still applies the payment (200).

###### From fix-wave-3-FixDunningEnd-report.md

- auto_advance=false subscription invoice + declined manual pay: dunning runs attempts 2–4 with no auto-charge job and no STK, then the subscription is UNPAID and the invoice UNCOLLECTIBLE; no dunning job remains queued.
- #280 refusal (amount above limit) still reaches UNPAID at attempt 5 with no STK (existing `tests/queue/auto-charge-limit.integration.test.ts`).
- Customer without phone: auto-charge emits `invoice.payment_failed` with `NO_PAYMENT_METHOD`, sets auto_advance false and attempt_count 4, and the subscription reaches UNPAID after the retry schedule; the job does not fail.
- Test clock path: advancing past `next_payment_attempt` drives the same sequence.
- Existing suites to run: tests/queue, tests/payments, tests/test-clocks, benefits/subscription-state-events, invoices/invoice-lifecycle.

###### From fix-wave-3-meter-deactivate-report.md

- Subscription moved from a price on meter M to a price on another meter after usage: before renewal, `updateMeter(M, {active:false})` → 409 METER_IN_USE; after renewal advances `current_period_start` past the item's `ended_at` → deactivates.
- Existing `metering-guards` status table (ACTIVE/TRIALING/PAST_DUE/PAUSED → 409, CANCELED/INCOMPLETE_EXPIRED → deactivated) and the racing-uncommitted-subscription case must still hold.

###### From fix-wave-3-proration-prompts-report.md

- Two or more open proration invoices in one pass: first initiation job has no delay, second `delay: 60_000`, third `120_000`; job ids unchanged.
- Five or more open proration invoices: all get a prompt, delays 0…(n−1)·60 s.
- Test-clock subscription: all prompts queued without delay.
- A skipped invoice (intent already PROCESSING) does not shift the next prompt's delay.
- `findUnconfirmedPaymentInitiations`: a delayed intent with `updated_at` older than 5 min but not-before within 5 min is not returned; once not-before is older than 5 min it is; a not-before for an older attempt is ignored; more than `limit` not-yet-due rows do not hide due ones.
- OpenAPI: PUT /subscriptions/{id} 409 lists `SEAT_QUANTITY_BELOW_ASSIGNED`.

###### From fix-wave-3-studio-jobs-report.md

- Studio: `advanceFailure` with event `{type: "incomplete_expiry", id}` returns label "Incomplete subscription expiry", record "Subscription", subscription route.
- Studio: both M-PESA templates carry a string `initiation_attempt`.
- Queue: an `incomplete_expiry` job that fails all attempts is re-queued by the next `enqueueDueIncompleteExpiries`; while it is waiting/delayed, a second sweep adds nothing.
- Existing `tests/queue/subscription-incomplete-expiry.integration.test.ts` and `tests/test-clocks/due-events.integration.test.ts` must still pass (not run).

###### From fix-wave-3-updated-at-report.md

- Kysely and generated-drizzle create on each of the 29 tables without `updated_at`: row inserts and `updated_at = created_at` (extend `tests/db/adapter-create.integration.test.ts`).
- Compiled Drizzle create: `updated_at = created_at` (previously JS time).
- `@senly/cli generate` against a pre-fix database emits 29 `set default statement_timestamp()` statements.

###### From review-whole-B.md

- I1: a subscription invoice with `auto_advance: false` and a declined manual pay leaves no dunning job queued; a customer without a phone reaches UNPAID after the retry schedule.
- M1: two open proration invoices produce two prompts at least 60 s apart, and both invoices end PAID.
- M2: deactivating a meter whose only remaining item is ended and already billed succeeds.
- M5: an incomplete-expiry job that failed 3 times is queued again by the next sweep.

###### From the 2026-11-08 defect fixes

Existing tests these fixes make wrong (update in the test pass):

- `tests/db/mysql-parity.integration.test.ts:620-635` writes usage records on a METERED price; send meter events instead (`createUsageEvent`, as in `metering-billing.integration.test.ts:175-188`).
- `packages/studio/tests/fixture-subscription-items.test.ts`: the fixture now seeds 66 items (four licensed TIERED/VOLUME usage items); the plan-item join must exclude usage prices (`p.usage_aggregation is null`).
- `tests/init/daraja-callback-routes.test.ts:266` and `tests/payments/c2b-status-verification.integration.test.ts:210,375`: the first C2B status job id is now `c2b-status-verify-<id>-1` (30 s delay); the verification deps gain `isConflicting`.
- `tests/queue/refund-reversal.integration.test.ts:366`: R000001 with a SUCCEEDED sibling now leaves the refund PROCESSING with `last_error.code = reversal_claimed_by_another_refund`, not FAILED.

New tests:

- Ended metered items: an ended item with no live item on its meter bills [period start, `ended_at`); a live item on the same meter bills the whole period once; two ended items bill once; an item ended in the previous period bills nothing; an event at exactly `ended_at` is not counted; DELETE of a METERED or reported-usage item returns `deleted: true` and bills its usage; a second concurrent DELETE is refused; a backdated event after an item ended is accepted when another subscription now bills the meter.
- Meter swap: moving an item from meter M to N mid-period keeps the item id and bills M up to the change; same-meter price changes and quantity-only updates write no ended copy.
- Dunning: an OPEN invoice with `amount_due <= 0` queues no further dunning job.
- Proration spacing: a second plan change while the first prompt is PROCESSING (or delayed) waits 60 s after that prompt; two subscriptions on one phone are spaced; test-clock prompts are never delayed; a PROCESSING intent older than 60 s adds no delay.
- Usage records: `POST /usage_records` on a METERED price returns 400 `USAGE_RECORD_ON_METERED_PRICE`, writes no row; a METERED PER_UNIT price gets this code, not `NOT_USAGE_BASED`.
- Paybill conflicts: a conflicting TransID never settles, also after the Redis keys expire; Pull recovery of a conflicting TransID returns duplicate; the conflict reason survives relabelling; a conflict after settlement logs "already settled".
- Invoice line amounts: a proration line above 2^31 stores and reads back; `quantity × unit_amount` above 2^53 returns 400 on create and on update with one field.
- Refund R000001: A FAILED with an accepted reversal then B R000001 then A late success, both orders and concurrently, post exactly one settlement and keep I12; the refund sweep keeps `reversal_claimed_by_another_refund`.
- Idempotency claim order: missing price, payment method, customer, subscription, invoice or payment intent on the four create routes returns its 404/400 with no `idempotency_records` row, and the corrected retry with the same key succeeds; a completed key still replays after the price is archived.

###### From the metering feature (credits remainder, expiry, aggregations)

Existing tests to update: `tests/benefits/grant-revoke-races.integration.test.ts` (`consumeMeterCredits` takes a 5th `period_end` argument); `tests/schemas/product-schema.integration.test.ts` (51 → 53 tables); `version-lock.test.ts` (new hash); `packages/studio/tests/domain-customer-state.test.ts` (~537) and `packages/studio/ui/tests/customer-state-view.test.ts` expected objects include `credits`; `benefit-form.test.ts` CREDITS fields include `expiresDays`.

New tests:

- Remainders: an oracle replay of the old logic checks after every grant, consume, revoke, restore, void and expire that `available == Σ remaining` and each remainder matches; each operation rerun is idempotent.
- Expiry: earliest expiry spent first; a credit is used only when `period_end < expires_at`; revoke after expiry takes 0; restore and void after expiry add the units back and expire them; the sweep stops at 100 per run, emits `customer.state_changed` and holds a credit while its renewal is pending; a test clock expires the credit at its exact date; customer state `available` and `credits[]` and `getMeterUsage.available_credits` agree; `expires_days` 0 and 3651 are refused.
- Aggregations: UNIQUE_COUNT (`"42"` = `42`, other types skipped), MIN, AVG (3, 4, 10 → 6; 1, 2 → 2; empty → 0; a sum above 2^53 stays exact); usage records with MIN and AVG; `USAGE_AGGREGATION_NEEDS_METER` with `param`; ingest on a UNIQUE_COUNT meter accepts a string or integer and refuses `1.5`; Studio usage-series and form cases.
- Idempotency settle: `findIdempotencyReplay` returns null for none/expired-lock/unreplayable, replays completed, throws 409 for a live lock and `StoredErrorResponse` for a stored failure, and throws reuse/expired errors; every one of the eight claim-order routes answers a retry during the first request with 409 `IDEMPOTENCY_IN_PROGRESS`; `/invoices/:id/pay` retried after PAID commits but before the key completes gets 409; named-row failures on `/payment_intents`, `/confirm` and seats store no record.
- Meter credits: existing `grant-revoke-races` (`consumeMeterCredits` without `periodEnd`) and `unique-violation-in-transaction` (`findMeterCreditBalances` without `at`) call the old shapes and must be updated.

###### From the time-zone feature

Existing tests to update: `tests/test-clocks/limits.test.ts` (4 calls) and `api.integration.test.ts:227` call `latestAllowedAdvance` without `zone`; `customer.schema.test.ts` fixture needs `time_zone: null`; `domain-writes-subscriptions.test.ts:186` and `domain-reads-subscriptions.test.ts:408` need `billing_time_zone` and `billing_cycle_anchor`; `advance.integration.test.ts:606` stub adapter needs `findInvoiceBillingTimeZone`; `subscription-lifecycle-simulation.integration.test.ts` must read `billing_time_zone` instead of assuming UTC.

New tests: 31 Jan 00:30 EAT renews 28 Feb, 31 Mar, 30 Apr; New York 14 Feb → 14 Mar 03:30 → 14 Apr 02:30; repeated 7 Nov 01:30 takes the earlier instant; DAY/WEEK periods of 23 h and 25 h on DST days; YEAR from 29 Feb lands on 28 Feb; same result from the anchor and from a late period end; test clocks across 31 Jan (EAT) and 14 Mar 2027 (New York); zone resolution customer → `billingTimeZone` → Nairobi; a customer zone edit leaves existing subscriptions alone; trial end N local days later; repeating discounts follow the zone; `billing_time_zone`/`billing_cycle_anchor` in responses and webhooks; "Due by" in EAT; customer routes store canonical zone, refuse `+03:00` with `INVALID_TIME_ZONE`, `PUT null` clears it; Studio handshake, `billingTimeZoneOf`, usage bucketing across 28 Mar 2027.

###### From the webhook endpoint health feature

Existing tests to update: `packages/webhooks/tests/signing.test.ts` (`webhookDeliveryHeaders` takes `secrets`); `tests/queue/webhook-replay.integration.test.ts` (new job data and `settleFailedWebhookDeliveryJob`/`reconcileWebhookDeliveries` signatures); `packages/studio/tests/domain-lane.test.ts` (3 new routes).

New tests: `parseRetryAfter` delta-seconds, HTTP-date, 24 h cap, invalid values; a throttled delivery waits without spending an attempt and is sent after 96 h; 410 disables and emits one `webhook_endpoint.disabled`; 120 h / 10 failures disables; rotation shared → own, own → shared, `expires_in_hours: 0`, idempotent replay; retention cuts payloads to the 8-key envelope, sets event data to `{}`, deletes finished deliveries after 90 days, second run changes nothing; doctor reports a sealed secret that no longer opens.

###### From the paybill conflict fixes

Existing tests to update: the fake adapter in `tests/api/routes/providers/daraja-c2b.test.ts` needs `lockPaymentReceiptByProviderTransactionId` and `updatePaymentReceiptUnderLock`.

New tests: settlement and Pull recovery against a conflicting receipt pay nothing and the marker survives; a Redis client without `setIfAbsent` stores the receipt with `verification_unavailable` and queues no job; the evidence marker holds both masked bindings and the flag is set on a receipt that already paid an invoice; a concurrent relabel never replaces `conflicting_confirmations`; a confirmation that differs from the validation binding is a conflict, and without a validation binding behaviour is unchanged; a Redis error while storing the validation binding still answers validation with `ResultCode` 0.

###### From the refund R000001 fixes

New tests: a refund flagged `reversal_claimed_by_another_refund` is canceled through the refund cancel route and only from PROCESSING; it is FAILED when the refund that owns the reversal settles; an immediate M-PESA refusal clears the reversal request marker; the status sweep keeps the flag under the refund row lock.
